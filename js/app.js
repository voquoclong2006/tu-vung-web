import {
  DAILY_LIMIT,
  DUOLINGO_LIMIT,
  LEARN_LIMIT,
  LocalGrader,
  ReviewPlan,
  Roadmap,
  VERDICT_META,
  VERDICT_SCORE,
  formatRelativeTime,
  isTestKind,
  isWordDuolingo,
  isWordKnown,
  makeQuizItems,
  shortDate,
  shuffle,
  worseVerdict,
} from "./core.js";
import { Speech, burstConfetti } from "./speech.js";
import { VocabStore } from "./store.js";
import { KeyboardFX } from "./keyboard-fx.js";

const PREFS_KEY = "vocab.web.prefs";
const CUSTOM_CFG_KEY = "vocab.web.supabaseConfig";

// 4 bảng màu theo quy tắc "2 màu dịu + 1 màu nổi bật" từ kênh @hoanganh_thrive
const THEMES = [
  { id: "flux", name: "FluxEdit", desc: "Obsidian · Cobalt · Cam san hô", swatches: ["#02070A", "#09318D", "#FC734D"] },
  { id: "solix", name: "SOLIX", desc: "Cobalt · Trắng · Hồng sáng", swatches: ["#09318D", "#FCFFFF", "#FD91CC"] },
  { id: "forest", name: "Forest Cream", desc: "Xanh rừng · Kem ấm · Hồng berry", swatches: ["#052A23", "#F9EFDB", "#D83995"] },
  { id: "midnight", name: "Midnight Sun", desc: "Navy · Xanh dịu · Vàng sáng", swatches: ["#0A1830", "#88B4E7", "#F5D742"] },
];

function loadPrefs() {
  try {
    return {
      direction: "en_vi",
      autoSpeak: true,
      keyFx: true,
      lastEmail: "",
      theme: "flux",
      ...(JSON.parse(localStorage.getItem(PREFS_KEY) || "{}")),
    };
  } catch {
    return { direction: "en_vi", autoSpeak: true, keyFx: true, lastEmail: "", theme: "flux" };
  }
}

function applyTheme(id) {
  const valid = THEMES.some((t) => t.id === id) ? id : "flux";
  prefs.theme = valid;
  document.documentElement.dataset.theme = valid;
  savePrefs(prefs);
}

function savePrefs(p) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {
    // ignore
  }
}

function loadConfig() {
  if (window.VOCAB_CONFIG?.supabaseUrl && window.VOCAB_CONFIG?.supabaseAnonKey) {
    return window.VOCAB_CONFIG;
  }
  try {
    const saved = JSON.parse(localStorage.getItem(CUSTOM_CFG_KEY) || "null");
    if (saved?.supabaseUrl && saved?.supabaseAnonKey) return saved;
  } catch {
    // ignore
  }
  return null;
}

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderProgressRing({ progress, size = 54, stroke = 6, color = "var(--correct)", labelHtml = "" }) {
  const clamped = Math.max(0, Math.min(1, progress || 0));
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const offset = c * (1 - clamped);
  return `
    <div class="ring-wrap" style="width:${size}px;height:${size}px">
      <svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
        <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="rgba(255,255,255,0.09)" stroke-width="${stroke}" />
        <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${color}" stroke-width="${stroke}"
                stroke-linecap="round" stroke-dasharray="${c}" stroke-dashoffset="${offset}"
                style="filter:drop-shadow(0 0 6px ${color});transition:stroke-dashoffset 0.5s ease" />
      </svg>
      <div class="ring-label">${labelHtml}</div>
    </div>
  `;
}

function renderBoxDots(box) {
  let html = '<span class="box-dots" title="Hộp ' + box + '/5">';
  for (let i = 1; i <= 5; i++) {
    html += `<span class="box-dot${i <= box ? " on" : ""}"></span>`;
  }
  return html + "</span>";
}

// ───────────── Trạng thái ứng dụng ─────────────

const prefs = loadPrefs();
applyTheme(prefs.theme);
let store = new VocabStore(loadConfig());
const keyFx = new KeyboardFX();
keyFx.init();
keyFx.setEnabled(prefs.keyFx);

function syncKeyFxContext() {
  if (!store.isSignedIn || state.modal || state.detailWordId) {
    keyFx.setContext("none");
  } else if (state.view === "quiz" && state.quiz && !state.quiz.finished && state.quiz.index < state.quiz.items.length) {
    keyFx.setContext("quiz");
  } else if (state.view === "learn" && state.learn && state.learn.words.length > 0) {
    keyFx.setContext("learn");
  } else {
    keyFx.setContext("none");
  }
}

function toggleKeyFx() {
  prefs.keyFx = !prefs.keyFx;
  savePrefs(prefs);
  keyFx.setEnabled(prefs.keyFx);
  const btn = document.getElementById("btn-toggle-kfx");
  if (btn) {
    btn.classList.toggle("on", prefs.keyFx);
    btn.setAttribute("aria-pressed", String(prefs.keyFx));
  }
  if (state.view === "quiz" && state.quiz?.phase === "answering") focusQuizInput();
}

const state = {
  view: "home", // home | quiz | learn
  selectedWeek: null,
  selectedCheckpointId: null,
  themeMenuOpen: false,
  // Login state
  loginSignUp: false,
  loginWorking: false,
  loginMessage: null,
  loginError: false,
  showConfigBox: false,
  // Quiz state
  quiz: null,
  // Learn state
  learn: null,
  // Modal state: null | { type: 'wordlist', filter, query } | { type: 'known', query } | { type: 'settings' }
  modal: null,
  detailWordId: null,
};

let undoTimer = null;
let gradeSeq = 0;

const appEl = document.getElementById("app");
const modalRoot = document.getElementById("modal-root");

function greetingText() {
  const h = new Date().getHours();
  return h < 11 ? "Chào buổi sáng" : h < 18 ? "Học chút nào" : "Ôn bài tối nay";
}

function currentSelectedWeek() {
  if (state.selectedWeek !== null) return state.selectedWeek;
  const avail = store.availableWeeks;
  if (avail.includes(store.currentWeek)) return store.currentWeek;
  return avail.length ? avail[avail.length - 1] : store.currentWeek;
}

// ───────────── Điều hướng bài học / bài kiểm tra ─────────────

function startQuiz({ title, kind, words, isRetry = false, items = null }) {
  const quizItems = items || makeQuizItems(words, prefs.direction);
  if (!quizItems.length) return;
  clearTimeout(undoTimer);
  gradeSeq += 1;
  state.view = "quiz";
  state.quiz = {
    title,
    kind,
    isRetry,
    items: quizItems,
    index: 0,
    answer: "",
    phase: "answering", // answering | grading | revealed
    revealed: null,
    results: [],
    knownWords: [],
    undo: null,
    finished: false,
    fx: null, // 'pop' | 'shake'
    sessionStartBox: new Map(),
    sessionWorstVerdict: new Map(),
  };
  render();
  focusQuizInput();
}

function startLearn(words) {
  if (!words.length) return;
  state.view = "learn";
  state.learn = {
    words: [...words],
    index: 0,
    flipped: new Set(),
  };
  render();
  if (prefs.autoSpeak && words[0]) Speech.say(words[0].word);
}

function closeStage() {
  clearTimeout(undoTimer);
  gradeSeq += 1;
  state.view = "home";
  state.quiz = null;
  state.learn = null;
  render();
}

function focusQuizInput() {
  requestAnimationFrame(() => {
    const inp = document.getElementById("quiz-answer-input");
    if (inp && !inp.disabled) inp.focus();
  });
}

// ───────────── Hành động trong Quiz ─────────────

async function submitQuizAnswer(giveUp = false) {
  const q = state.quiz;
  if (!q || q.phase !== "answering" || q.finished || q.index >= q.items.length) return;
  const typed = giveUp ? "" : q.answer.trim();
  if (giveUp) q.answer = "";
  if (!giveUp && !typed) return;

  const current = q.items[q.index];
  const freshWord = store.wordById(current.word.id) || current.word;
  const mySeq = ++gradeSeq;
  q.phase = "grading";
  render();

  const result = giveUp
    ? { verdict: "wrong", graded_by: "local", feedback: null }
    : await store.grade(typed, freshWord, current.mode);

  if (mySeq !== gradeSeq || !state.quiz) return;

  if (q.isRetry || result.verdict === "pending") {
    store.record({ word: freshWord, mode: current.mode, kind: q.kind, answer: typed, result, updateSRS: false });
  } else {
    const startBox = q.sessionStartBox.has(freshWord.id) ? q.sessionStartBox.get(freshWord.id) : freshWord.box;
    q.sessionStartBox.set(freshWord.id, startBox);
    const worst = worseVerdict(q.sessionWorstVerdict.get(freshWord.id), result.verdict);
    q.sessionWorstVerdict.set(freshWord.id, worst);
    store.record({
      word: freshWord,
      mode: current.mode,
      kind: q.kind,
      answer: typed,
      result,
      srsBox: startBox,
      srsVerdict: worst,
      updateSRS: true,
    });
  }

  q.results.push({ item: current, answer: typed, result });
  q.phase = "revealed";
  q.revealed = result;
  q.fx = result.verdict === "correct" ? "pop" : result.verdict === "wrong" ? "shake" : null;
  render();

  if (result.verdict === "correct") burstConfetti();
  if (prefs.autoSpeak && current.mode === "vi_en") Speech.say(freshWord.word);
}

function nextQuizItem() {
  const q = state.quiz;
  if (!q || q.phase !== "revealed" || q.finished) return;
  q.fx = null;
  if (q.index + 1 < q.items.length) {
    q.index += 1;
    q.answer = "";
    q.phase = "answering";
    q.revealed = null;
    render();
    focusQuizInput();
  } else {
    q.finished = true;
    render();
    const scored = q.results.filter((r) => !store.isKnown(r.item.word));
    const graded = scored.map((r) => VERDICT_SCORE[r.result.verdict]).filter((s) => s !== null && s !== undefined);
    const score = graded.length ? graded.reduce((a, b) => a + b, 0) / graded.length : 0;
    if (graded.length && score >= Roadmap.passMark) {
      setTimeout(() => burstConfetti(), 300);
    }
  }
}

function markCurrentKnown() {
  const q = state.quiz;
  if (!q || q.phase !== "answering" || q.finished || q.index >= q.items.length) return;
  const word = q.items[q.index].word;
  const removed = [];
  for (let i = q.index; i < q.items.length; i++) {
    if (q.items[i].word.id === word.id) removed.push({ offset: i, item: q.items[i] });
  }
  const removeIds = new Set(removed.map((r) => r.item.id));
  const isLast = q.index >= q.items.length - removed.length;
  store.setKnown(word, true);
  if (!q.knownWords.some((w) => w.id === word.id)) q.knownWords.push(word);
  q.items = q.items.filter((it) => !removeIds.has(it.id));
  q.answer = "";
  clearTimeout(undoTimer);
  if (isLast) {
    q.undo = null;
    q.finished = true;
  } else {
    const undoId = crypto.randomUUID();
    q.undo = { id: undoId, word, removed };
    undoTimer = setTimeout(() => {
      if (state.quiz?.undo?.id === undoId) {
        state.quiz.undo = null;
        render();
      }
    }, 5000);
  }
  render();
  if (!isLast) focusQuizInput();
}

function undoKnownInQuiz() {
  const q = state.quiz;
  if (!q || !q.undo || q.finished) return;
  const u = q.undo;
  clearTimeout(undoTimer);
  store.setKnown(u.word, false);
  q.knownWords = q.knownWords.filter((w) => w.id !== u.word.id);
  const firstAt = q.phase === "answering" ? q.index : Math.min(q.index + 1, q.items.length);
  q.items.splice(firstAt, 0, u.removed[0].item);
  for (const entry of u.removed.slice(1)) {
    const target = Math.min(Math.max(entry.offset, firstAt + 1), q.items.length);
    q.items.splice(target, 0, entry.item);
  }
  q.undo = null;
  render();
  if (q.phase === "answering") focusQuizInput();
}

function retryQuizMistakes() {
  const q = state.quiz;
  if (!q) return;
  const seen = new Set();
  const missed = [];
  for (const r of q.results) {
    if ((r.result.verdict === "wrong" || r.result.verdict === "close") && !store.isKnown(r.item.word)) {
      const key = `${r.item.word.id}-${r.item.mode}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const fresh = store.wordById(r.item.word.id) || r.item.word;
      missed.push({ id: crypto.randomUUID(), word: fresh, mode: r.item.mode });
    }
  }
  if (!missed.length) return;
  startQuiz({
    title: "Làm lại từ sai",
    kind: "daily",
    isRetry: true,
    items: shuffle(missed),
  });
}

// ───────────── Hành động trong Learn ─────────────

function flipLearnCard() {
  const l = state.learn;
  if (!l || !l.words.length) return;
  const word = l.words[l.index];
  if (l.flipped.has(word.id)) {
    l.flipped.delete(word.id);
  } else {
    l.flipped.add(word.id);
    store.markStudied(word);
  }
  render();
}

function moveLearn(delta) {
  const l = state.learn;
  if (!l || !l.words.length) return;
  const next = Math.max(0, Math.min(l.words.length - 1, l.index + delta));
  if (next === l.index) return;
  l.index = next;
  render();
  if (prefs.autoSpeak) Speech.say(l.words[l.index].word);
}

function finishLearnToQuiz() {
  const l = state.learn;
  if (!l) return;
  const remaining = l.words.filter((w) => !store.isKnown(w));
  if (remaining.length) {
    startQuiz({ title: "Kiểm tra từ mới", kind: "daily", words: shuffle(remaining) });
  } else {
    closeStage();
  }
}

// ───────────── Render: Login ─────────────

function renderLogin() {
  const showCfg = state.showConfigBox || store.isDemo;
  const savedCfg = loadConfig();
  return `
    <div class="login-wrap">
      <div class="login-box">
        <div class="login-hero">
          <div class="logo-mark"><span>Aa</span></div>
          <h1 style="margin:6px 0 0;font-size:34px;font-weight:800">Từ Vựng</h1>
          <p style="margin:0;font-size:15px;color:var(--text-secondary)">
            Gõ nghĩa, nhớ lâu. Đồng bộ trực tiếp với app iPhone của bạn.
          </p>
        </div>

        ${
          !store.isDemo
            ? `
          <form id="login-form" class="glass card" style="display:flex;flex-direction:column;gap:14px">
            <div>
              <label class="field-label" for="login-email">Email</label>
              <input id="login-email" class="text-input" type="email" autocomplete="username"
                     placeholder="ban@email.com" value="${esc(prefs.lastEmail)}" required />
            </div>
            <div>
              <label class="field-label" for="login-password">Mật khẩu</label>
              <input id="login-password" class="text-input" type="password"
                     autocomplete="${state.loginSignUp ? "new-password" : "current-password"}"
                     placeholder="${state.loginSignUp ? "Tối thiểu 6 ký tự" : "Mật khẩu"}" minlength="6" required />
            </div>
            ${
              state.loginMessage
                ? `<div style="font-size:13.5px;font-weight:600;text-align:center;color:${
                    state.loginError ? "var(--wrong)" : "var(--correct)"
                  }">${esc(state.loginMessage)}</div>`
                : ""
            }
            <button type="submit" class="btn btn-primary btn-block" ${state.loginWorking ? "disabled" : ""}>
              ${
                state.loginWorking
                  ? '<span class="spinner"></span> Đang xử lý…'
                  : state.loginSignUp
                    ? "Tạo tài khoản"
                    : "Đăng nhập"
              }
            </button>
            ${
              window.VOCAB_CONFIG?.allowSignUp === false
                ? ""
                : `<button type="button" id="toggle-signup-btn" class="btn btn-secondary btn-sm btn-block">
                    ${state.loginSignUp ? "Đã có tài khoản? Đăng nhập" : "Lần đầu dùng? Tạo tài khoản"}
                  </button>`
            }
          </form>
        `
            : ""
        }

        ${
          showCfg
            ? `
          <form id="config-form" class="glass card" style="display:flex;flex-direction:column;gap:12px">
            <div style="font-weight:700;font-size:15px">Kết nối Supabase</div>
            <div style="font-size:13px;color:var(--text-secondary)">
              Chưa tìm thấy <code>web/config.js</code>. Nhập URL và khoá publishable (an toàn cho trình duyệt) để đăng nhập, hoặc dùng chế độ Demo.
            </div>
            <div>
              <label class="field-label" for="cfg-url">SUPABASE_URL</label>
              <input id="cfg-url" class="text-input" type="url" placeholder="https://xxxx.supabase.co"
                     value="${esc(savedCfg?.supabaseUrl || "")}" required />
            </div>
            <div>
              <label class="field-label" for="cfg-key">SUPABASE_ANON_KEY (publishable)</label>
              <input id="cfg-key" class="text-input" type="text" placeholder="sb_publishable_..."
                     value="${esc(savedCfg?.supabaseAnonKey || "")}" required />
            </div>
            <button type="submit" class="btn btn-primary btn-sm btn-block">Lưu cấu hình</button>
          </form>
        `
            : ""
        }
      </div>
    </div>
  `;
}

// ───────────── Render: Home ─────────────

function chipIcon(status) {
  return { done: "✓", due: "🔔", overdue: "!", upcoming: "○", empty: "−" }[status] || "○";
}

function chipLabel(kind) {
  return { block: "3 ngày", biweekly: "2 tuần", hard: "từ khó", weekly: "cả tuần" }[kind] || "cả tuần";
}

function renderThemeOptions() {
  return THEMES.map((t) => {
    const active = prefs.theme === t.id;
    return `
      <button type="button" class="theme-option${active ? " active" : ""}" data-pick-theme="${t.id}">
        <div style="min-width:0">
          <div style="font-size:14px;font-weight:700">${esc(t.name)}${active ? ' <span style="color:var(--accent)">· đang dùng</span>' : ""}</div>
          <div style="font-size:12px;color:var(--text-secondary)">${esc(t.desc)}</div>
          <div class="theme-hex-row">${t.swatches.join(" · ")}</div>
        </div>
        <span class="theme-swatches-mini">
          ${t.swatches.map((hex) => `<span class="theme-swatch-chip" style="background:${hex}"></span>`).join("")}
        </span>
      </button>
    `;
  }).join("");
}

function renderHome() {
  const week = store.currentWeek;
  const selWeek = currentSelectedWeek();
  const activeTheme = THEMES.find((t) => t.id === prefs.theme) || THEMES[0];
  const dueTotal = store.dueWords.length + store.duolingoDue.length;
  const newWords = store.newWords;
  const learnBatch = newWords.slice(0, LEARN_LIMIT);
  const selfStudyCount = newWords.filter((w) => w.source === "auto").length;

  const weekCheckpoints = ReviewPlan.checkpoints(week);
  const defaultFocus = store.focusCheckpoint;
  const selectedCp =
    (state.selectedCheckpointId &&
      [...store.recentCheckpoints, ...ReviewPlan.checkpoints(week + 1)].find((c) => c.id === state.selectedCheckpointId)) ||
    defaultFocus;

  const focusHtml = selectedCp ? renderFocusRow(selectedCp) : "";

  const selWords = store.reviewWordsInWeek(selWeek);
  const selKnown = store.wordsInWeek(selWeek).length - selWords.length;
  const selScore = store.weeklyScore(selWeek);
  const selPassed = selScore ? selScore.score >= Roadmap.passMark : false;

  const dailyDue = store.dueWords;
  const duoDue = store.duolingoDue;
  const lit = store.streak > 0;

  return `
    <div class="shell">
      <header class="topbar">
        <div class="brand-meta">
          <span class="week-kicker">${
            week === 0 ? "LỘ TRÌNH BẮT ĐẦU 02/11" : esc(Roadmap.label(week).toUpperCase())
          } · BẢN MÁY TÍNH</span>
          <h1 class="greeting">${esc(greetingText())}</h1>
        </div>
        <div class="topbar-actions">
          <div class="streak-badge${lit ? "" : " dim"}" title="Chuỗi ${store.streak} ngày học liên tiếp">
            <span class="streak-flame">${lit ? "🔥" : "🕯️"}</span>
            <div>
              <div class="streak-num">${store.streak}</div>
              <div class="streak-unit">ngày</div>
            </div>
          </div>
          <div class="theme-switcher-wrap">
            <button type="button" class="theme-pill" id="btn-theme-menu" title="Đổi bảng phối màu (2 màu dịu + 1 màu nổi)">
              <span class="swatch-dots">
                ${activeTheme.swatches.map((hex) => `<span class="swatch-dot" style="background:${hex}"></span>`).join("")}
              </span>
              <span>${esc(activeTheme.name)}</span>
            </button>
            ${
              state.themeMenuOpen
                ? `<div class="theme-popover" id="theme-popover">
                    <div class="theme-popover-title">Phối màu · 2 dịu + 1 nổi</div>
                    ${renderThemeOptions()}
                  </div>`
                : ""
            }
          </div>
          ${
            !store.isDemo
              ? `<button class="icon-btn" id="btn-sync" title="Đồng bộ dữ liệu với Supabase">
                  ${store.isSyncing ? '<span class="spinner"></span>' : "↻"} Đồng bộ
                </button>`
              : ""
          }
          <button class="icon-btn" id="btn-wordlist" title="Mở sổ từ vựng">📚 Sổ từ</button>
          <button class="icon-btn circle" id="btn-settings" title="Cài đặt">⚙️</button>
        </div>
      </header>

      <section class="stats-grid">
        <button class="glass stat-card" data-open-list="all">
          <div class="stat-top">
            <span class="icon-tile sm">📖</span>
            <span style="color:var(--text-muted);font-size:13px">›</span>
          </div>
          <div class="stat-val">${store.words.length}</div>
          <div class="stat-label">tổng số từ</div>
        </button>
        <button class="glass stat-card" data-open-list="due">
          <div class="stat-top">
            <span class="icon-tile sm${dueTotal > 0 ? " accent" : ""}">⏱</span>
            <span style="color:var(--text-muted);font-size:13px">›</span>
          </div>
          <div class="stat-val${dueTotal > 0 ? " accent" : ""}">${dueTotal}</div>
          <div class="stat-label">cần ôn</div>
        </button>
        <button class="glass stat-card" data-open-list="mastered">
          <div class="stat-top">
            <span class="icon-tile sm">★</span>
            <span style="color:var(--text-muted);font-size:13px">›</span>
          </div>
          <div class="stat-val">${store.masteredCount}</div>
          <div class="stat-label">đã thuộc</div>
        </button>
      </section>

      ${
        newWords.length > 0
          ? `
        <button class="glass glass-hero action-card" id="btn-learn-new" style="margin-bottom:18px">
          <span class="icon-tile accent">✨</span>
          <div class="action-body">
            <div class="action-title">Học từ mới</div>
            <div class="action-sub">${
              newWords.length > LEARN_LIMIT
                ? `${newWords.length} từ chưa học · lượt này ${learnBatch.length} từ`
                : `${newWords.length} từ chưa học`
            }</div>
            ${selfStudyCount > 0 ? `<div class="action-note">🌙 ${selfStudyCount} từ tự học (ngày nghỉ)</div>` : ""}
          </div>
          <span class="round-action">→</span>
        </button>
      `
          : ""
      }

      <div class="dash-grid">
        <div class="col-stack">
          ${
            week >= 1
              ? `
            <section class="glass card">
              <div class="card-head">
                <div class="card-title">📅 Lịch ôn ${esc(Roadmap.label(week).toLowerCase())}</div>
                ${
                  selectedCp && selectedCp.id !== defaultFocus?.id
                    ? `<button class="pill-btn" id="btn-reset-cp">Về đợt ưu tiên</button>`
                    : ""
                }
              </div>
              <div class="chips-row">
                ${weekCheckpoints
                  .map((c) => {
                    const st = store.statusOf(c);
                    const isSel = selectedCp?.id === c.id;
                    return `
                      <button class="cp-chip st-${st}${isSel ? " selected" : ""}" data-select-cp="${esc(c.id)}" title="${esc(c.title)}">
                        <span class="cp-icon">${chipIcon(st)}</span>
                        <span class="cp-day">${esc(c.shortDay)}</span>
                        <span class="cp-kind">${esc(chipLabel(c.kind))}</span>
                      </button>
                    `;
                  })
                  .join("")}
              </div>
              ${focusHtml ? `<div class="divider"></div>${focusHtml}` : ""}
            </section>
          `
              : ""
          }

          <section class="glass card">
            <div class="card-head">
              <div class="card-title">✅ Tự chọn tuần &amp; chiều hỏi</div>
              <select id="week-select" class="week-select" aria-label="Chọn tuần">
                ${(store.availableWeeks.length ? store.availableWeeks : [selWeek])
                  .map(
                    (w) =>
                      `<option value="${w}" ${w === selWeek ? "selected" : ""}>${esc(Roadmap.label(w))}</option>`
                  )
                  .join("")}
              </select>
            </div>

            <div class="weekly-hero">
              <div class="big-count">
                <span class="big-count-num">${selWords.length}</span>
                <span style="color:var(--text-secondary)">từ</span>
                ${
                  selKnown > 0
                    ? `<span style="font-size:13px;color:var(--text-muted)">· ${selKnown} đã biết</span>`
                    : ""
                }
              </div>
              ${
                selScore
                  ? `
                <div style="display:flex;align-items:center;gap:12px">
                  <span style="font-size:13px;font-weight:700;color:${
                    selPassed ? "var(--correct)" : "var(--wrong)"
                  }">${selPassed ? "Đạt" : "Cần ôn bù"}</span>
                  ${renderProgressRing({
                    progress: selScore.score,
                    size: 54,
                    stroke: 6,
                    color: selPassed ? "var(--correct)" : "var(--wrong)",
                    labelHtml: `<span style="font-size:14px">${Math.round(selScore.score * 100)}</span>`,
                  })}
                </div>
              `
                  : ""
              }
            </div>

            <div class="segmented" style="margin-bottom:16px" role="radiogroup" aria-label="Chiều hỏi">
              ${[
                ["en_vi", "Anh → Việt"],
                ["vi_en", "Việt → Anh"],
                ["both", "Cả hai"],
              ]
                .map(
                  ([val, lbl]) =>
                    `<button type="button" data-dir="${val}" class="${prefs.direction === val ? "active" : ""}">${lbl}</button>`
                )
                .join("")}
            </div>

            <button class="btn btn-primary btn-block" id="btn-start-week" ${selWords.length === 0 ? "disabled" : ""}>
              ▶ Bắt đầu kiểm tra ${esc(Roadmap.label(selWeek).toLowerCase())}
            </button>
          </section>
        </div>

        <div class="col-stack">
          <button class="glass action-card" id="btn-daily" ${dailyDue.length === 0 ? "disabled" : ""}>
            <span class="icon-tile">🧠</span>
            <div class="action-body">
              <div class="action-title">Ôn hôm nay</div>
              <div class="action-sub">${
                dailyDue.length === 0
                  ? "Không còn từ nào đến hạn 🎉"
                  : dailyDue.length > DAILY_LIMIT
                    ? `${dailyDue.length} từ đến hạn · lượt này ${DAILY_LIMIT} từ`
                    : `${dailyDue.length} từ đến hạn ôn`
              }</div>
            </div>
            <span class="round-action ${dailyDue.length === 0 ? "disabled" : "calm"}">→</span>
          </button>

          ${
            store.hasDuolingo
              ? `
            <button class="glass action-card" id="btn-duolingo" ${duoDue.length === 0 ? "disabled" : ""}>
              <span class="icon-tile">🦉</span>
              <div class="action-body">
                <div class="action-title">Ôn từ Duolingo</div>
                <div class="action-sub">${
                  duoDue.length === 0
                    ? "Hôm nay xong rồi 🎉"
                    : duoDue.length > DUOLINGO_LIMIT
                      ? `${duoDue.length} từ đến hạn · lượt này ${DUOLINGO_LIMIT} từ`
                      : `${duoDue.length} từ hôm nay`
                }</div>
              </div>
              <span class="round-action ${duoDue.length === 0 ? "disabled" : "calm"}">→</span>
            </button>
          `
              : ""
          }

          <button class="glass action-card" id="btn-known">
            <span class="icon-tile">✓</span>
            <div class="action-body">
              <div class="action-title">Từ đã biết</div>
              <div class="action-sub">${
                store.knownCount === 0 ? "Chưa có từ nào" : `${store.knownCount} từ chắc chắn đã biết`
              }</div>
            </div>
            <span class="round-action quiet">›</span>
          </button>

          ${
            store.isDemo
              ? `<div class="note-banner note-demo"><span>ℹ️ Đang chạy chế độ Demo (8 từ mẫu). Tạo <code>web/config.js</code> để đồng bộ tài khoản thật.</span></div>`
              : ""
          }
          ${
            store.pendingCount > 0
              ? `<div class="note-banner note-pending">⏳ ${store.pendingCount} câu đang chờ gia sư chấm ở buổi học sau</div>`
              : ""
          }
          ${
            store.syncError
              ? `<div class="note-banner note-error">⚠️ Chưa đồng bộ được: ${esc(store.syncError)}</div>`
              : ""
          }

          <div class="glass card" style="padding:14px 18px">
            <div style="font-size:12.5px;font-weight:700;color:var(--text-secondary);margin-bottom:8px">⌨️ Phím tắt máy tính</div>
            <div style="font-size:12.5px;color:var(--text-muted);display:flex;flex-wrap:wrap;gap:8px 14px">
              <span><kbd>Enter</kbd> Kiểm tra / Tiếp</span>
              <span><kbd>Space</kbd> Lật thẻ</span>
              <span><kbd>←</kbd> <kbd>→</kbd> Chuyển thẻ</span>
              <span><kbd>Alt+K</kbd> Đã biết</span>
              <span><kbd>Alt+R</kbd> Đọc to</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderFocusRow(c) {
  const st = store.statusOf(c);
  const words = store.wordsForCheckpoint(c);
  const remaining = store.remainingWords(c);
  const left = remaining.length < words.length ? `còn ${remaining.length}/${words.length} từ` : `${words.length} từ`;
  let subtitle = "";
  if (st === "done") {
    const sc = store.scoreOf(c);
    subtitle = sc !== null ? `Đã xong · ${Math.round(sc * 100)}%` : "Đã xong";
  } else if (st === "due") {
    subtitle = `Hôm nay · ${left}`;
  } else if (st === "overdue") {
    subtitle = `Làm bù (hạn ${shortDate(c.date)}) · ${left}`;
  } else if (st === "upcoming") {
    subtitle = `Mở vào ${c.shortDay} ${shortDate(c.date)}${words.length ? ` · ${words.length} từ` : ""}`;
  } else {
    subtitle = c.kind === "hard" ? "Không có từ khó nào 🎉" : "Không có từ nào học trong mấy ngày này";
  }
  const title = c.week !== store.currentWeek && !c.title.includes("tuần") ? `${c.title} · tuần ${c.week}` : c.title;
  const canStart = (st === "due" || st === "overdue") && remaining.length > 0;
  const btnIcon = canStart ? "▶" : st === "done" ? "✓" : "🔒";
  return `
    <button class="focus-row" id="btn-start-focus" data-cp-id="${esc(c.id)}" ${canStart ? "" : "disabled"}>
      <div>
        <div class="focus-title">${esc(title)}</div>
        <div class="focus-sub${st === "overdue" ? " overdue" : ""}">${esc(subtitle)}</div>
      </div>
      <span class="round-action${canStart ? "" : " disabled"}">${btnIcon}</span>
    </button>
  `;
}

// ───────────── Render: Quiz ─────────────

function renderQuiz() {
  const q = state.quiz;
  if (!q) return "";
  if (q.finished || q.index >= q.items.length) return renderQuizSummary(q);

  const item = q.items[q.index];
  const word = store.wordById(item.word.id) || item.word;
  const revealed = q.phase === "revealed" ? q.revealed : null;
  const enVi = item.mode === "en_vi";

  const completed = Math.min(q.index + (revealed ? 1 : 0), q.items.length);
  const pct = Math.min(100, (completed / Math.max(q.items.length, 1)) * 100);

  const tally = (v) => q.results.filter((r) => r.result.verdict === v).length;
  let combo = 0;
  for (let i = q.results.length - 1; i >= 0; i--) {
    if (q.results[i].result.verdict === "correct") combo++;
    else break;
  }

  const verdictMeta = revealed ? VERDICT_META[revealed.verdict] : null;
  const alternatives = (word.accepted || []).filter((a) => a !== word.meaning_vi).slice(0, 5);

  return `
    <div class="stage">
      <div class="stage-top">
        <div class="stage-bar">
          <button class="icon-btn circle" id="btn-stage-close" title="Đóng (Esc)">✕</button>
          <span class="stage-title">${esc(q.title)}</span>
          <div class="stage-bar-right">
            <button type="button" class="kfx-toggle${prefs.keyFx ? " on" : ""}" id="btn-toggle-kfx"
                    aria-pressed="${prefs.keyFx ? "true" : "false"}"
                    title="Bật/tắt hiệu ứng nhận diện bàn phím 3D">
              <span class="kfx-toggle-dot"></span>
              <span>Phím 3D</span>
            </button>
            <span class="stage-counter">${q.index + 1}/${q.items.length}</span>
          </div>
        </div>
        <div class="progress-track">
          <div class="progress-fill" style="width:${pct}%"></div>
        </div>
      </div>

      <div class="card-stage">
        ${
          q.undo
            ? `
          <div class="undo-toast">
            <span style="color:var(--correct)">✓</span>
            <span>“${esc(q.undo.word.word)}” đã biết, sẽ không ôn nữa</span>
            <button type="button" id="btn-undo-known">Hoàn tác (Alt+Z)</button>
          </div>
        `
            : ""
        }

        <div class="glass flip-card${revealed ? ` v-${revealed.verdict}` : ""}${q.fx ? ` ${q.fx}` : ""}">
          ${
            !revealed
              ? `
            <div class="card-face">
              <span class="card-badge-chip">${
                enVi ? "NGHĨA CỦA TỪ NÀY LÀ GÌ?" : "TỪ TIẾNG ANH NÀO CÓ NGHĨA NÀY?"
              }</span>
              <div class="${enVi ? "prompt-word" : "prompt-meaning"}">${esc(enVi ? word.word : word.meaning_vi)}</div>
              <div class="word-meta">
                ${enVi && word.ipa ? `<span>${esc(word.ipa)}</span>` : ""}
                ${word.pos ? `<span class="word-pos">${esc(word.pos)}</span>` : ""}
                ${
                  enVi
                    ? `<button type="button" class="speak-btn sm" data-speak="${esc(word.word)}" title="Đọc to (Alt+R)">🔊</button>`
                    : ""
                }
              </div>
            </div>
          `
              : `
            <div class="card-face">
              <span class="verdict-pill" style="background:color-mix(in srgb, ${verdictMeta.color} 18%, transparent);color:${verdictMeta.color}">
                ${verdictMeta.symbol} ${esc(verdictMeta.title)}
              </span>
              <div style="display:inline-flex;align-items:center;gap:12px">
                <span class="prompt-word" style="font-size:clamp(28px,4vw,40px)">${esc(word.word)}</span>
                <button type="button" class="speak-btn sm" data-speak="${esc(word.word)}" title="Đọc to (Alt+R)">🔊</button>
              </div>
              ${word.ipa || word.pos ? `<div class="word-meta">${word.ipa ? `<span>${esc(word.ipa)}</span>` : ""}${word.pos ? `<span class="word-pos">${esc(word.pos)}</span>` : ""}</div>` : ""}
              <div class="answer-meaning">${esc(word.meaning_vi)}</div>
              ${alternatives.length ? `<div class="alt-meanings">${esc(alternatives.join(" · "))}</div>` : ""}
              ${
                revealed.feedback
                  ? `<div class="feedback-box" style="background:color-mix(in srgb, ${verdictMeta.color} 14%, transparent);color:${verdictMeta.color}">${esc(revealed.feedback)}</div>`
                  : ""
              }
              ${
                word.example_en
                  ? `
                <div class="example-box">
                  <div class="example-en">
                    <span>“${esc(word.example_en)}”</span>
                    <button type="button" class="speak-btn sm" data-speak="${esc(word.example_en)}" title="Đọc câu ví dụ">🔊</button>
                  </div>
                  ${word.example_vi ? `<div class="example-vi">${esc(word.example_vi)}</div>` : ""}
                </div>
              `
                  : ""
              }
            </div>
          `
          }
        </div>
      </div>

      <div style="display:flex;flex-direction:column;gap:12px">
        <div class="status-row">
          <div class="tallies">
            ${["correct", "close", "wrong"]
              .map((v) => {
                const n = tally(v);
                const m = VERDICT_META[v];
                return `<span class="tally${n === 0 ? " dim" : ""}" style="color:${m.color}">${m.symbol} ${n}</span>`;
              })
              .join("")}
            ${combo >= 2 ? `<span class="combo-pill">🔥 ×${combo}</span>` : ""}
          </div>
          ${
            !revealed
              ? `<button type="button" class="pill-btn" id="btn-mark-known" ${
                  q.phase === "grading" ? "disabled" : ""
                } title="Bỏ qua và không ôn lại từ này (Alt+K)">✓ Đã biết</button>`
              : ""
          }
        </div>

        ${
          revealed
            ? `
          <div style="display:flex;flex-direction:column;gap:10px">
            ${
              q.answer
                ? `<div class="typed-chip" style="background:color-mix(in srgb, ${verdictMeta.color} 14%, transparent);color:${verdictMeta.color}">Bạn gõ: ${esc(q.answer)}</div>`
                : ""
            }
            <button type="button" class="btn btn-primary btn-block" id="btn-quiz-next">
              ${q.index + 1 < q.items.length ? "Tiếp tục →" : "Xem kết quả →"}
            </button>
          </div>
        `
            : `
          <div style="display:flex;flex-direction:column;gap:12px">
            <input id="quiz-answer-input" class="answer-input" type="text" autocomplete="off"
                   spellcheck="${enVi ? "true" : "false"}"
                   placeholder="${enVi ? "Gõ nghĩa theo cách bạn hiểu…" : "Gõ từ tiếng Anh…"}"
                   value="${esc(q.answer)}" ${q.phase === "grading" ? "disabled" : ""} />
            <div class="btn-row">
              <button type="button" class="btn btn-secondary" id="btn-give-up" ${q.phase === "grading" ? "disabled" : ""}>
                Không nhớ (Alt+X)
              </button>
              <button type="button" class="btn btn-primary" id="btn-quiz-submit" ${
                q.phase === "grading" || !q.answer.trim() ? "disabled" : ""
              }>
                ${q.phase === "grading" ? '<span class="spinner"></span> Đang chấm…' : "Kiểm tra (Enter)"}
              </button>
            </div>
          </div>
        `
        }

        <div class="shortcuts-hint">
          <span><kbd data-kfx-key="enter">Enter</kbd> ${revealed ? "Tiếp tục" : "Kiểm tra"}</span>
          <span><kbd data-kfx-key="alt-x">Alt+X</kbd> Không nhớ</span>
          <span><kbd data-kfx-key="alt-k">Alt+K</kbd> Đã biết</span>
          <span><kbd data-kfx-key="alt-r">Alt+R</kbd> Đọc to</span>
          <span><kbd data-kfx-key="esc">Esc</kbd> Đóng</span>
        </div>
      </div>
    </div>
  `;
}

function renderQuizSummary(q) {
  const scored = q.results.filter((r) => !store.isKnown(r.item.word));
  const graded = scored.map((r) => VERDICT_SCORE[r.result.verdict]).filter((s) => s !== null && s !== undefined);
  const score = graded.length ? graded.reduce((a, b) => a + b, 0) / graded.length : 0;
  const passed = score >= Roadmap.passMark;
  const missed = scored.filter((r) => r.result.verdict !== "correct");
  const canRetry = missed.some((r) => r.result.verdict === "wrong" || r.result.verdict === "close");
  const count = (v) => scored.filter((r) => r.result.verdict === v).length;

  return `
    <div class="stage">
      <div class="summary-shell">
        <div class="stage-title">${esc(q.title)}</div>

        ${
          graded.length === 0
            ? `
          <div style="text-align:center;padding:24px 0">
            <div style="font-size:54px;color:var(--correct);margin-bottom:8px">✓</div>
            <div style="font-size:18px;font-weight:700">${
              q.knownWords.length ? "Không còn câu nào để chấm" : "Chưa có câu nào được chấm"
            }</div>
          </div>
        `
            : `
          ${renderProgressRing({
            progress: score,
            size: 204,
            stroke: 16,
            color: passed ? "var(--correct)" : "var(--wrong)",
            labelHtml: `
              <span style="font-size:48px;line-height:1">${Math.round(score * 100)}%</span>
              ${
                isTestKind(q.kind)
                  ? `<span style="font-size:12px;letter-spacing:1.4px;margin-top:6px;color:${
                      passed ? "var(--correct)" : "var(--wrong)"
                    }">${passed ? "ĐẠT" : "CẦN ÔN BÙ"}</span>`
                  : ""
              }
            `,
          })}

          <div class="summary-pills">
            ${[
              ["correct", "đúng"],
              ["close", "gần đúng"],
              ["wrong", "sai"],
              ...(count("pending") > 0 ? [["pending", "chờ chấm"]] : []),
            ]
              .map(([v, lbl]) => {
                const c = VERDICT_META[v].color;
                return `
                  <div class="summary-pill" style="background:color-mix(in srgb, ${c} 12%, transparent);border-color:color-mix(in srgb, ${c} 30%, transparent)">
                    <div class="summary-pill-num" style="color:${c}">${count(v)}</div>
                    <div class="summary-pill-lbl">${lbl}</div>
                  </div>
                `;
              })
              .join("")}
          </div>
        `
        }

        ${
          q.knownWords.length
            ? `
          <div class="glass card" style="width:100%">
            <div style="font-weight:700;font-size:16px;margin-bottom:12px">Đã biết · không tính điểm</div>
            <div class="review-list">
              ${q.knownWords
                .map((w) => {
                  const known = store.isKnown(w);
                  return `
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:12px">
                      <div>
                        <span style="color:${known ? "var(--correct)" : "var(--text-muted)"}">${known ? "✓" : "↺"}</span>
                        <strong>${esc(w.word)}</strong> = <span style="color:var(--text-secondary)">${esc(w.meaning_vi)}</span>
                      </div>
                      <button type="button" class="pill-btn" data-toggle-known="${esc(w.id)}">
                        ${known ? "Bỏ đánh dấu" : "Đánh dấu lại"}
                      </button>
                    </div>
                  `;
                })
                .join("")}
            </div>
          </div>
        `
            : ""
        }

        ${
          missed.length
            ? `
          <div class="glass card" style="width:100%">
            <div style="font-weight:700;font-size:16px">Cần xem lại (${missed.length})</div>
            <div class="review-list">
              ${missed
                .map((r) => {
                  const m = VERDICT_META[r.result.verdict];
                  return `
                    <div class="review-item">
                      <span style="color:${m.color};font-weight:800;font-size:16px">${m.symbol}</span>
                      <div>
                        <div style="font-weight:700">${esc(r.item.word.word)} = ${esc(r.item.word.meaning_vi)}</div>
                        <div style="font-size:13px;color:var(--text-secondary)">${
                          r.answer ? `Bạn gõ: ${esc(r.answer)}` : "Bạn bỏ qua"
                        }</div>
                      </div>
                    </div>
                  `;
                })
                .join("")}
            </div>
          </div>
        `
            : ""
        }

        <div style="width:100%;display:flex;flex-direction:column;gap:10px">
          ${
            canRetry
              ? `<button type="button" class="btn btn-primary btn-block" id="btn-retry-mistakes">↻ Làm lại các từ sai</button>`
              : ""
          }
          <button type="button" class="btn btn-secondary btn-block" id="btn-stage-close">Xong (Esc)</button>
        </div>
      </div>
    </div>
  `;
}

// ───────────── Render: Learn ─────────────

function renderLearn() {
  const l = state.learn;
  if (!l || !l.words.length) return "";
  const word = l.words[l.index];
  const isFlipped = l.flipped.has(word.id);
  const known = store.isKnown(word);
  const pct = ((l.index + 1) / Math.max(l.words.length, 1)) * 100;
  const quizCount = l.words.filter((w) => !store.isKnown(w)).length;
  const alternatives = (word.accepted || []).filter((a) => a !== word.meaning_vi).slice(0, 6);

  return `
    <div class="stage">
      <div class="stage-top">
        <div class="stage-bar">
          <button class="icon-btn circle" id="btn-stage-close" title="Đóng (Esc)">✕</button>
          <span class="stage-title">Học từ mới</span>
          <div class="stage-bar-right">
            <button type="button" class="kfx-toggle${prefs.keyFx ? " on" : ""}" id="btn-toggle-kfx"
                    aria-pressed="${prefs.keyFx ? "true" : "false"}"
                    title="Bật/tắt hiệu ứng nhận diện bàn phím 3D">
              <span class="kfx-toggle-dot"></span>
              <span>Phím 3D</span>
            </button>
            <span class="stage-counter">${l.index + 1}/${l.words.length}</span>
          </div>
        </div>
        <div class="progress-track">
          <div class="progress-fill" style="width:${pct}%"></div>
        </div>
      </div>

      <div class="card-stage">
        <div class="glass${isFlipped ? " glass-hero" : ""} flip-card learn-card" id="learn-card-tap">
          ${
            word.source === "auto"
              ? `<div class="learn-card-corner-left"><span class="self-study-tag">🌙 Tự học · ngày nghỉ</span></div>`
              : ""
          }
          <div class="learn-card-corner-right">
            <button type="button" class="pill-btn${known ? " active" : ""}" data-toggle-known="${esc(word.id)}" title="Đánh dấu đã biết (K)">
              ${known ? "✓ Đã biết" : "○ Đã biết"}
            </button>
          </div>

          ${
            !isFlipped
              ? `
            <div class="card-face">
              <div class="prompt-word">${esc(word.word)}</div>
              <div class="word-meta">
                ${word.ipa ? `<span>${esc(word.ipa)}</span>` : ""}
                ${word.pos ? `<span class="word-pos">${esc(word.pos)}</span>` : ""}
              </div>
              <button type="button" class="speak-btn" data-speak="${esc(word.word)}" title="Đọc to (R)">🔊</button>
              <div style="font-size:13px;color:var(--text-muted);margin-top:8px">Bấm vào thẻ hoặc <kbd>Space</kbd> để xem nghĩa</div>
            </div>
          `
              : `
            <div class="card-face">
              <div style="display:inline-flex;align-items:center;gap:10px">
                <span style="font-size:24px;font-weight:800">${esc(word.word)}</span>
                <button type="button" class="speak-btn sm" data-speak="${esc(word.word)}" title="Đọc từ (R)">🔊</button>
              </div>
              <div class="answer-meaning" style="font-size:clamp(26px,3.8vw,34px)">${esc(word.meaning_vi)}</div>
              ${alternatives.length ? `<div class="alt-meanings">${esc(alternatives.join(" · "))}</div>` : ""}
              ${
                word.example_en
                  ? `
                <div class="example-box">
                  <div class="example-en">
                    <span>“${esc(word.example_en)}”</span>
                    <button type="button" class="speak-btn sm" data-speak="${esc(word.example_en)}" title="Đọc câu ví dụ (E)">🔊</button>
                  </div>
                  ${word.example_vi ? `<div class="example-vi">${esc(word.example_vi)}</div>` : ""}
                </div>
              `
                  : ""
              }
            </div>
          `
          }
        </div>
      </div>

      <div style="display:flex;flex-direction:column;gap:10px">
        <div style="display:grid;grid-template-columns:126px 1fr;gap:12px">
          <button type="button" class="btn btn-secondary" id="btn-learn-prev" style="white-space:nowrap" ${l.index === 0 ? "disabled" : ""}>← Trước</button>
          ${
            l.index + 1 < l.words.length
              ? `<button type="button" class="btn btn-primary" id="btn-learn-next">Từ tiếp theo →</button>`
              : `<button type="button" class="btn btn-primary" id="btn-learn-quiz">${
                  quizCount > 0 ? `✓ Kiểm tra ngay ${quizCount} từ` : "Xong"
                }</button>`
          }
        </div>

        <div class="shortcuts-hint">
          <span><kbd data-kfx-key="space">Space</kbd> Lật thẻ</span>
          <span><kbd data-kfx-key="left">←</kbd> <kbd data-kfx-key="right">→</kbd> Chuyển thẻ</span>
          <span><kbd data-kfx-key="r">R</kbd> Đọc từ</span>
          <span><kbd data-kfx-key="e">E</kbd> Đọc ví dụ</span>
          <span><kbd data-kfx-key="k">K</kbd> Đã biết</span>
          <span><kbd data-kfx-key="esc">Esc</kbd> Đóng</span>
        </div>
      </div>
    </div>
  `;
}

// ───────────── Render: Modals ─────────────

function renderWordListRows(filter, query) {
  let base;
  if (filter === "due") {
    const ids = new Set([...store.dueWords, ...store.duolingoDue].map((w) => w.id));
    base = store.words.filter((w) => ids.has(w.id));
  } else if (filter === "mastered") {
    base = store.words.filter((w) => w.box >= 4 || isWordKnown(w));
  } else {
    base = store.words;
  }

  if (!base.length) {
    const msg =
      filter === "due"
        ? ["🎉", "Không còn từ nào đến hạn", "Hôm nay bạn đã ôn hết rồi."]
        : filter === "mastered"
          ? ["⭐", "Chưa có từ nào thuộc", 'Từ lên hộp 4–5 hoặc được bấm "Đã biết" sẽ nằm ở đây.']
          : ["📚", "Chưa có từ nào", "Sau mỗi buổi học, gia sư sẽ thêm từ mới vào đây."];
    return `<div class="empty-state"><div class="empty-state-icon">${msg[0]}</div><div style="font-weight:700;color:var(--text);margin-bottom:4px">${msg[1]}</div><div>${msg[2]}</div></div>`;
  }

  const q = LocalGrader.normalizeVi(query || "");
  const filtered = q
    ? base.filter((w) => LocalGrader.normalizeVi(w.word).includes(q) || LocalGrader.normalizeVi(w.meaning_vi).includes(q))
    : base;

  if (!filtered.length) {
    return `<div class="empty-state"><div class="empty-state-icon">🔍</div><div>Không tìm thấy từ khớp “${esc(query)}”.</div></div>`;
  }

  const groups = [
    ...[...store.availableWeeks].reverse().map((w) => ({
      title: Roadmap.label(w),
      words: filtered.filter((x) => x.week === w && !isWordDuolingo(x)),
    })),
    { title: "Duolingo", words: filtered.filter(isWordDuolingo) },
  ].filter((g) => g.words.length > 0);

  return groups
    .map(
      (g) => `
      <div class="section-heading">${esc(g.title)} · ${g.words.length} từ</div>
      ${g.words
        .map((w) => {
          const known = isWordKnown(w);
          const last = store.lastAttempt(w);
          const m = last ? VERDICT_META[last.verdict] : null;
          return `
            <div class="word-row">
              <button type="button" class="word-row-main" data-open-word="${esc(w.id)}">
                <div style="min-width:0">
                  <div class="word-en${known ? " dim" : ""}">${esc(w.word)}</div>
                  <div class="word-vi">${esc(w.meaning_vi)}</div>
                </div>
                <div style="display:flex;flex-direction:column;align-items:flex-end;gap:5px;flex-shrink:0">
                  ${renderBoxDots(w.box)}
                  ${m ? `<span style="font-size:12px;color:${m.color}">${m.symbol}</span>` : ""}
                </div>
              </button>
              <button type="button" class="pill-btn${known ? " active" : ""}" data-toggle-known="${esc(w.id)}" title="${
                known ? "Bỏ đánh dấu đã biết" : "Đánh dấu đã biết"
              }">${known ? "✓" : "○"}</button>
            </div>
          `;
        })
        .join("")}
    `
    )
    .join("");
}

function renderKnownRows(query) {
  const known = store.words
    .filter(isWordKnown)
    .sort((a, b) => new Date(b.known_at).getTime() - new Date(a.known_at).getTime());

  const total = store.words.length;
  const lastWeek = known.filter((w) => Date.now() - new Date(w.known_at).getTime() < 7 * 86_400_000).length;

  const summary = `
    <div class="glass card" style="margin-bottom:16px">
      <div style="display:flex;align-items:center;gap:18px">
        ${renderProgressRing({
          progress: total ? known.length / total : 0,
          size: 72,
          stroke: 8,
          color: "var(--correct)",
          labelHtml: '<span style="font-size:22px;color:var(--correct)">✓</span>',
        })}
        <div>
          <div style="display:flex;align-items:baseline;gap:8px">
            <span style="font-size:36px;font-weight:800;line-height:1">${known.length}</span>
            <span style="color:var(--text-secondary)">/ ${total} từ</span>
          </div>
          <div style="font-size:13.5px;color:var(--text-secondary);margin-top:4px">
            ${lastWeek > 0 ? `+${lastWeek} từ trong 7 ngày qua` : "Chắc chắn đã biết, không phải ôn nữa"}
          </div>
        </div>
      </div>
    </div>
  `;

  if (!known.length) {
    return (
      summary +
      `<div class="empty-state"><div class="empty-state-icon">✓</div><div>Bấm "Đã biết" ở từ bạn chắc chắn nhớ, từ đó sẽ nằm ở đây và không phải ôn nữa.</div></div>`
    );
  }

  const q = LocalGrader.normalizeVi(query || "");
  const filtered = q
    ? known.filter((w) => LocalGrader.normalizeVi(w.word).includes(q) || LocalGrader.normalizeVi(w.meaning_vi).includes(q))
    : known;

  const byWeek = new Map();
  for (const w of filtered) {
    const wk = Roadmap.week(new Date(w.known_at));
    if (!byWeek.has(wk)) byWeek.set(wk, []);
    byWeek.get(wk).push(w);
  }
  const weeks = [...byWeek.keys()].sort((a, b) => b - a);

  return (
    summary +
    weeks
      .map(
        (wk) => `
        <div class="section-heading">Biết trong ${esc(Roadmap.label(wk).toLowerCase())} · ${byWeek.get(wk).length} từ</div>
        ${byWeek
          .get(wk)
          .map(
            (w) => `
            <div class="word-row">
              <button type="button" class="word-row-main" data-open-word="${esc(w.id)}">
                <div>
                  <div class="word-en">${esc(w.word)}</div>
                  <div class="word-vi">${esc(w.meaning_vi)}</div>
                </div>
                <div style="text-align:right;font-size:12px;color:var(--text-muted)">
                  <div>${esc(Roadmap.label(w.week))}</div>
                  <div>${esc(shortDate(w.known_at))}</div>
                </div>
              </button>
              <button type="button" class="pill-btn" data-toggle-known="${esc(w.id)}">Ôn lại</button>
            </div>
          `
          )
          .join("")}
      `
      )
      .join("")
  );
}

function renderModal() {
  let html = "";
  if (state.modal) {
    if (state.modal.type === "wordlist") {
      const titles = { all: "Sổ từ vựng", due: "Cần ôn hôm nay", mastered: "Đã thuộc" };
      html += `
        <div class="modal-backdrop" data-close-modal="main">
          <div class="modal-panel" onclick="event.stopPropagation()">
            <div class="modal-header">
              <h2 class="modal-title">${titles[state.modal.filter] || "Sổ từ vựng"}</h2>
              <button class="btn btn-secondary btn-sm" data-close-modal="main">Xong</button>
            </div>
            <div class="modal-subbar">
              <div class="segmented">
                ${[
                  ["all", `Tất cả (${store.words.length})`],
                  ["due", `Cần ôn (${store.dueWords.length + store.duolingoDue.length})`],
                  ["mastered", `Đã thuộc (${store.masteredCount})`],
                ]
                  .map(
                    ([f, lbl]) =>
                      `<button type="button" data-list-filter="${f}" class="${state.modal.filter === f ? "active" : ""}">${lbl}</button>`
                  )
                  .join("")}
              </div>
              <input id="modal-search" class="text-input" type="search" placeholder="Tìm từ hoặc nghĩa (có dấu hoặc không dấu)…"
                     value="${esc(state.modal.query || "")}" />
            </div>
            <div class="modal-body" id="modal-list-body">
              ${renderWordListRows(state.modal.filter, state.modal.query)}
            </div>
          </div>
        </div>
      `;
    } else if (state.modal.type === "known") {
      html += `
        <div class="modal-backdrop" data-close-modal="main">
          <div class="modal-panel" onclick="event.stopPropagation()">
            <div class="modal-header">
              <h2 class="modal-title">Từ đã biết</h2>
              <button class="btn btn-secondary btn-sm" data-close-modal="main">Xong</button>
            </div>
            <div class="modal-subbar">
              <input id="modal-search" class="text-input" type="search" placeholder="Tìm trong các từ đã biết…"
                     value="${esc(state.modal.query || "")}" />
            </div>
            <div class="modal-body" id="modal-list-body">
              ${renderKnownRows(state.modal.query)}
            </div>
          </div>
        </div>
      `;
    } else if (state.modal.type === "settings") {
      html += `
        <div class="modal-backdrop" data-close-modal="main">
          <div class="modal-panel narrow" onclick="event.stopPropagation()">
            <div class="modal-header">
              <h2 class="modal-title">Cài đặt</h2>
              <button class="btn btn-secondary btn-sm" data-close-modal="main">Xong</button>
            </div>
            <div class="modal-body">
              <div class="section-heading">Tài khoản</div>
              <div class="settings-group">
                ${
                  store.isDemo
                    ? `<div class="settings-row"><span style="color:var(--close)">Chế độ Demo (chưa có web/config.js)</span></div>`
                    : `
                  <div class="settings-row">
                    <span>Email</span>
                    <span class="settings-val">${esc(store.email || "-")}</span>
                  </div>
                  <div class="settings-row">
                    <span>Đồng bộ Supabase</span>
                    <button type="button" class="btn btn-secondary btn-sm" id="btn-settings-sync" ${store.isSyncing ? "disabled" : ""}>
                      ${store.isSyncing ? '<span class="spinner"></span> Đang đồng bộ…' : "↻ Đồng bộ ngay"}
                    </button>
                  </div>
                `
                }
              </div>

              <div class="section-heading">Phối màu (2 màu dịu + 1 màu nổi)</div>
              <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:16px">
                ${renderThemeOptions()}
              </div>

              <div class="section-heading">Học trên máy tính</div>
              <div class="settings-group">
                <label class="settings-row" style="cursor:pointer">
                  <span>Tự đọc phát âm tiếng Anh</span>
                  <input type="checkbox" id="chk-autospeak" ${prefs.autoSpeak ? "checked" : ""} style="width:18px;height:18px;accent-color:var(--accent)" />
                </label>
                <label class="settings-row" style="cursor:pointer">
                  <span>Hiệu ứng bàn phím 3D &amp; Flow glow</span>
                  <input type="checkbox" id="chk-keyfx" ${prefs.keyFx ? "checked" : ""} style="width:18px;height:18px;accent-color:var(--accent)" />
                </label>
              </div>

              <div class="section-heading">Thống kê</div>
              <div class="settings-group">
                <div class="settings-row"><span>Tổng số từ</span><span class="settings-val">${store.words.length}</span></div>
                <div class="settings-row"><span>Đã thuộc (hộp 4–5 hoặc Đã biết)</span><span class="settings-val">${store.masteredCount}</span></div>
                <div class="settings-row"><span>Số lần trả lời (120 ngày)</span><span class="settings-val">${store.attempts.length}</span></div>
                <div class="settings-row"><span>Chuỗi ngày học</span><span class="settings-val">${store.streak} ngày</span></div>
              </div>

              ${
                !store.isDemo
                  ? `<button type="button" class="btn btn-danger btn-block" id="btn-signout">Đăng xuất</button>`
                  : ""
              }
            </div>
          </div>
        </div>
      `;
    }
  }

  if (state.detailWordId) {
    const w = store.wordById(state.detailWordId);
    if (w) {
      const known = isWordKnown(w);
      const history = store.attempts.filter((a) => a.word_id === w.id).slice(0, 8);
      html += `
        <div class="modal-backdrop" style="z-index:120" data-close-modal="detail">
          <div class="modal-panel narrow" onclick="event.stopPropagation()">
            <div class="modal-header">
              <h2 class="modal-title">Chi tiết từ</h2>
              <button class="btn btn-secondary btn-sm" data-close-modal="detail">Đóng</button>
            </div>
            <div class="modal-body" style="display:flex;flex-direction:column;gap:14px">
              <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px">
                <div>
                  <div style="font-size:34px;font-weight:800;line-height:1.1">${esc(w.word)}</div>
                  <div class="word-meta" style="justify-content:flex-start;margin-top:6px">
                    ${w.ipa ? `<span>${esc(w.ipa)}</span>` : ""}
                    ${w.pos ? `<span class="word-pos">${esc(w.pos)}</span>` : ""}
                  </div>
                </div>
                <button type="button" class="speak-btn" data-speak="${esc(w.word)}" title="Đọc to">🔊</button>
              </div>

              <div class="answer-meaning" style="font-size:24px">${esc(w.meaning_vi)}</div>
              ${
                w.accepted?.length
                  ? `<div style="font-size:14px;color:var(--text-secondary)">Cũng hiểu là: ${esc(w.accepted.join(", "))}</div>`
                  : ""
              }
              ${
                w.example_en
                  ? `
                <div class="glass card" style="padding:14px 16px">
                  <div style="font-style:italic;display:flex;align-items:center;gap:8px;justify-content:space-between">
                    <span>“${esc(w.example_en)}”</span>
                    <button type="button" class="speak-btn sm" data-speak="${esc(w.example_en)}">🔊</button>
                  </div>
                  ${w.example_vi ? `<div style="font-size:13.5px;color:var(--text-secondary);margin-top:4px">${esc(w.example_vi)}</div>` : ""}
                </div>
              `
                  : ""
              }

              <div style="display:flex;justify-content:space-between;font-size:13.5px;color:var(--text-secondary)">
                <span>Hộp ${w.box}/5 · ${esc(Roadmap.label(w.week))}</span>
                <span>${known ? "Đã biết: không ôn nữa" : `Ôn lại: ${esc(formatRelativeTime(w.due_at, store.clock))}`}</span>
              </div>

              <button type="button" class="btn btn-secondary btn-block" data-toggle-known="${esc(w.id)}">
                ${known ? "↺ Bỏ đánh dấu (ôn lại từ này)" : "✓ Đã biết, bỏ qua khi ôn"}
              </button>

              ${
                history.length
                  ? `
                <div>
                  <div class="section-heading">Lịch sử (${history.length} gần nhất)</div>
                  <div class="settings-group">
                    ${history
                      .map((a) => {
                        const m = VERDICT_META[a.verdict];
                        return `
                          <div class="settings-row">
                            <span style="display:inline-flex;align-items:center;gap:8px">
                              <span style="color:${m.color};font-weight:800">${m.symbol}</span>
                              <span>${esc(a.answer || "(bỏ qua)")}</span>
                            </span>
                            <span class="settings-val">${esc(shortDate(a.created_at))}</span>
                          </div>
                        `;
                      })
                      .join("")}
                  </div>
                </div>
              `
                  : ""
              }
            </div>
          </div>
        </div>
      `;
    }
  }

  modalRoot.innerHTML = html;
  bindModalEvents();
  syncKeyFxContext();
}

// ───────────── Render chính & Gắn sự kiện ─────────────

function render() {
  if (!store.isSignedIn) {
    appEl.innerHTML = renderLogin();
    modalRoot.innerHTML = "";
    bindLoginEvents();
    syncKeyFxContext();
    return;
  }

  if (state.view === "quiz") {
    appEl.innerHTML = renderQuiz();
    bindQuizEvents();
  } else if (state.view === "learn") {
    appEl.innerHTML = renderLearn();
    bindLearnEvents();
  } else {
    appEl.innerHTML = renderHome();
    bindHomeEvents();
  }
  renderModal();
}

function bindLoginEvents() {
  document.getElementById("login-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = document.getElementById("login-email").value.trim().toLowerCase();
    const password = document.getElementById("login-password").value;
    prefs.lastEmail = email;
    savePrefs(prefs);
    state.loginWorking = true;
    state.loginMessage = null;
    render();
    try {
      if (state.loginSignUp) {
        const signedIn = await store.signUp(email, password);
        if (!signedIn) {
          state.loginError = false;
          state.loginMessage = "Đã tạo tài khoản. Mở email xác nhận rồi quay lại đăng nhập.";
          state.loginSignUp = false;
        }
      } else {
        await store.signIn(email, password);
      }
    } catch (err) {
      state.loginError = true;
      state.loginMessage = err?.message || String(err);
    } finally {
      state.loginWorking = false;
      render();
    }
  });

  document.getElementById("toggle-signup-btn")?.addEventListener("click", () => {
    state.loginSignUp = !state.loginSignUp;
    state.loginMessage = null;
    render();
  });

  document.getElementById("config-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const supabaseUrl = document.getElementById("cfg-url").value.trim();
    const supabaseAnonKey = document.getElementById("cfg-key").value.trim();
    localStorage.setItem(CUSTOM_CFG_KEY, JSON.stringify({ supabaseUrl, supabaseAnonKey }));
    store = new VocabStore({ supabaseUrl, supabaseAnonKey });
    store.subscribe(() => {
      if (state.view === "home") render();
      else if (state.modal || state.detailWordId) renderModal();
    });
    await store.init();
    state.showConfigBox = false;
    render();
  });
}

function bindHomeEvents() {
  document.getElementById("btn-theme-menu")?.addEventListener("click", (e) => {
    e.stopPropagation();
    state.themeMenuOpen = !state.themeMenuOpen;
    render();
  });

  appEl.querySelectorAll("[data-pick-theme]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      applyTheme(btn.dataset.pickTheme);
      state.themeMenuOpen = false;
      render();
    });
  });

  document.getElementById("btn-sync")?.addEventListener("click", () => store.refresh());
  document.getElementById("btn-wordlist")?.addEventListener("click", () => {
    state.modal = { type: "wordlist", filter: "all", query: "" };
    renderModal();
  });
  document.getElementById("btn-settings")?.addEventListener("click", () => {
    state.modal = { type: "settings" };
    renderModal();
  });
  document.getElementById("btn-known")?.addEventListener("click", () => {
    state.modal = { type: "known", query: "" };
    renderModal();
  });

  appEl.querySelectorAll("[data-open-list]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.modal = { type: "wordlist", filter: btn.dataset.openList, query: "" };
      renderModal();
    });
  });

  document.getElementById("btn-learn-new")?.addEventListener("click", () => {
    startLearn(store.newWords.slice(0, LEARN_LIMIT));
  });

  appEl.querySelectorAll("[data-select-cp]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.selectedCheckpointId = btn.dataset.selectCp;
      render();
    });
  });

  document.getElementById("btn-reset-cp")?.addEventListener("click", () => {
    state.selectedCheckpointId = null;
    render();
  });

  document.getElementById("btn-start-focus")?.addEventListener("click", (e) => {
    const id = e.currentTarget.dataset.cpId;
    const cp = [...store.recentCheckpoints, ...ReviewPlan.checkpoints(store.currentWeek + 1)].find((c) => c.id === id);
    if (!cp) return;
    const rem = store.remainingWords(cp);
    const title = cp.week !== store.currentWeek && !cp.title.includes("tuần") ? `${cp.title} · tuần ${cp.week}` : cp.title;
    startQuiz({ title, kind: cp.kind, words: shuffle(rem) });
  });

  document.getElementById("week-select")?.addEventListener("change", (e) => {
    state.selectedWeek = Number(e.target.value);
    render();
  });

  appEl.querySelectorAll("[data-dir]").forEach((btn) => {
    btn.addEventListener("click", () => {
      prefs.direction = btn.dataset.dir;
      savePrefs(prefs);
      render();
    });
  });

  document.getElementById("btn-start-week")?.addEventListener("click", () => {
    const wk = currentSelectedWeek();
    const words = store.reviewWordsInWeek(wk);
    const kind = wk === 0 ? "daily" : wk % 2 === 0 ? "biweekly" : "weekly";
    startQuiz({ title: `Kiểm tra ${Roadmap.label(wk).toLowerCase()}`, kind, words: shuffle(words) });
  });

  document.getElementById("btn-daily")?.addEventListener("click", () => {
    startQuiz({ title: "Ôn hôm nay", kind: "daily", words: shuffle(store.dueWords.slice(0, DAILY_LIMIT)) });
  });

  document.getElementById("btn-duolingo")?.addEventListener("click", () => {
    startQuiz({ title: "Ôn từ Duolingo", kind: "daily", words: shuffle(store.duolingoDue.slice(0, DUOLINGO_LIMIT)) });
  });
}

function bindQuizEvents() {
  document.getElementById("btn-stage-close")?.addEventListener("click", closeStage);
  document.getElementById("btn-toggle-kfx")?.addEventListener("click", toggleKeyFx);
  document.getElementById("btn-give-up")?.addEventListener("click", () => submitQuizAnswer(true));
  document.getElementById("btn-quiz-submit")?.addEventListener("click", () => submitQuizAnswer(false));
  document.getElementById("btn-quiz-next")?.addEventListener("click", nextQuizItem);
  document.getElementById("btn-mark-known")?.addEventListener("click", markCurrentKnown);
  document.getElementById("btn-undo-known")?.addEventListener("click", undoKnownInQuiz);
  document.getElementById("btn-retry-mistakes")?.addEventListener("click", retryQuizMistakes);

  const inp = document.getElementById("quiz-answer-input");
  if (inp) {
    inp.addEventListener("input", (e) => {
      if (!state.quiz) return;
      state.quiz.answer = e.target.value;
      const submitBtn = document.getElementById("btn-quiz-submit");
      if (submitBtn) submitBtn.disabled = state.quiz.phase === "grading" || !state.quiz.answer.trim();
    });
    inp.addEventListener("keydown", (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        submitQuizAnswer(false);
      }
    });
  }

  appEl.querySelectorAll("[data-speak]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      Speech.say(btn.dataset.speak);
    });
  });

  appEl.querySelectorAll("[data-toggle-known]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const w = store.wordById(btn.dataset.toggleKnown);
      if (w) {
        store.setKnown(w, !isWordKnown(w));
        render();
      }
    });
  });
}

function bindLearnEvents() {
  document.getElementById("btn-stage-close")?.addEventListener("click", closeStage);
  document.getElementById("btn-toggle-kfx")?.addEventListener("click", toggleKeyFx);
  document.getElementById("learn-card-tap")?.addEventListener("click", flipLearnCard);
  document.getElementById("btn-learn-prev")?.addEventListener("click", () => moveLearn(-1));
  document.getElementById("btn-learn-next")?.addEventListener("click", () => moveLearn(1));
  document.getElementById("btn-learn-quiz")?.addEventListener("click", finishLearnToQuiz);

  appEl.querySelectorAll("[data-speak]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      Speech.say(btn.dataset.speak);
    });
  });

  appEl.querySelectorAll("[data-toggle-known]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const w = store.wordById(btn.dataset.toggleKnown);
      if (w) {
        store.setKnown(w, !isWordKnown(w));
        render();
      }
    });
  });
}

function bindModalEvents() {
  modalRoot.querySelectorAll("[data-close-modal]").forEach((el) => {
    el.addEventListener("click", () => {
      if (el.dataset.closeModal === "detail") state.detailWordId = null;
      else state.modal = null;
      renderModal();
      if (state.view === "home") render();
    });
  });

  modalRoot.querySelectorAll("[data-list-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (state.modal?.type === "wordlist") {
        state.modal.filter = btn.dataset.listFilter;
        renderModal();
      }
    });
  });

  const searchInp = document.getElementById("modal-search");
  if (searchInp) {
    searchInp.addEventListener("input", (e) => {
      if (!state.modal) return;
      state.modal.query = e.target.value;
      const body = document.getElementById("modal-list-body");
      if (body) {
        body.innerHTML =
          state.modal.type === "wordlist"
            ? renderWordListRows(state.modal.filter, state.modal.query)
            : renderKnownRows(state.modal.query);
        bindModalRowActions(body);
      }
    });
  }

  bindModalRowActions(modalRoot);

  document.getElementById("btn-settings-sync")?.addEventListener("click", async () => {
    await store.refresh();
    renderModal();
  });

  document.getElementById("chk-autospeak")?.addEventListener("change", (e) => {
    prefs.autoSpeak = e.target.checked;
    savePrefs(prefs);
  });

  document.getElementById("chk-keyfx")?.addEventListener("change", (e) => {
    prefs.keyFx = e.target.checked;
    savePrefs(prefs);
    keyFx.setEnabled(prefs.keyFx);
  });

  modalRoot.querySelectorAll("[data-pick-theme]").forEach((btn) => {
    btn.addEventListener("click", () => {
      applyTheme(btn.dataset.pickTheme);
      render();
    });
  });

  document.getElementById("btn-signout")?.addEventListener("click", () => {
    state.modal = null;
    state.detailWordId = null;
    store.signOut();
    render();
  });
}

function bindModalRowActions(container) {
  container.querySelectorAll("[data-open-word]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.detailWordId = btn.dataset.openWord;
      renderModal();
    });
  });

  container.querySelectorAll("[data-toggle-known]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const w = store.wordById(btn.dataset.toggleKnown);
      if (!w) return;
      store.setKnown(w, !isWordKnown(w));
      if (state.modal?.type === "wordlist" || state.modal?.type === "known") {
        const body = document.getElementById("modal-list-body");
        if (body) {
          body.innerHTML =
            state.modal.type === "wordlist"
              ? renderWordListRows(state.modal.filter, state.modal.query)
              : renderKnownRows(state.modal.query);
          bindModalRowActions(body);
        }
        // Cập nhật lại badge số đếm ở tab filter nếu cần
        if (state.detailWordId) renderModal();
      } else {
        renderModal();
      }
      if (state.view === "home") {
        appEl.innerHTML = renderHome();
        bindHomeEvents();
      }
    });
  });

  container.querySelectorAll("[data-speak]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      Speech.say(btn.dataset.speak);
    });
  });
}

// Đóng menu chọn bảng màu khi bấm ra ngoài
document.addEventListener("click", (e) => {
  if (state.themeMenuOpen && !e.target.closest?.(".theme-switcher-wrap")) {
    state.themeMenuOpen = false;
    render();
  }
});

// ───────────── Phím tắt toàn cục cho máy tính ─────────────

document.addEventListener("keydown", (e) => {
  if (e.isComposing || e.keyCode === 229) return;

  if (e.key === "Escape") {
    if (state.themeMenuOpen) {
      state.themeMenuOpen = false;
      render();
      return;
    }
    if (state.detailWordId) {
      state.detailWordId = null;
      renderModal();
      return;
    }
    if (state.modal) {
      state.modal = null;
      renderModal();
      return;
    }
    if (state.view === "quiz" || state.view === "learn") {
      closeStage();
      return;
    }
  }

  if (state.modal || state.detailWordId || !store.isSignedIn) return;

  if (state.view === "quiz" && state.quiz) {
    const q = state.quiz;
    if (q.finished) return;
    if (e.altKey && e.code === "KeyK" && q.phase === "answering") {
      e.preventDefault();
      markCurrentKnown();
    } else if (e.altKey && e.code === "KeyZ" && q.undo) {
      e.preventDefault();
      undoKnownInQuiz();
    } else if (e.altKey && e.code === "KeyX" && q.phase === "answering") {
      e.preventDefault();
      submitQuizAnswer(true);
    } else if (e.altKey && e.code === "KeyR") {
      const it = q.items[q.index];
      if (it && (it.mode === "en_vi" || q.phase === "revealed")) {
        e.preventDefault();
        Speech.say(it.word.word);
      }
    } else if (e.key === "Enter" && q.phase === "revealed") {
      e.preventDefault();
      nextQuizItem();
    }
    return;
  }

  if (state.view === "learn" && state.learn) {
    const l = state.learn;
    const word = l.words[l.index];
    if (!word) return;
    if (e.code === "Space" || e.key === "Enter") {
      e.preventDefault();
      flipLearnCard();
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      if (l.index + 1 < l.words.length) moveLearn(1);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      moveLearn(-1);
    } else if (!e.metaKey && !e.ctrlKey && e.code === "KeyR") {
      e.preventDefault();
      Speech.say(word.word);
    } else if (!e.metaKey && !e.ctrlKey && e.code === "KeyE" && word.example_en) {
      e.preventDefault();
      Speech.say(word.example_en);
    } else if (!e.metaKey && !e.ctrlKey && e.code === "KeyK") {
      e.preventDefault();
      store.setKnown(word, !store.isKnown(word));
      render();
    }
  }
});

// Tự làm mới đồng hồ & đồng bộ khi quay lại tab trình duyệt
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && store.isSignedIn) {
    store.refreshClock();
    store.refresh();
  }
});

// Khởi động ứng dụng
store.subscribe(() => {
  if (state.view === "home") render();
  else if (!store.isSignedIn) render();
});

(async () => {
  await store.init();
  render();
  if (store.isSignedIn && !store.isDemo) {
    await store.refresh();
  }
})();

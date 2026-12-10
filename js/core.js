// Logic dùng chung của app "Từ Vựng" — giữ khớp 100% với bản Swift (VocabApp v1.13) và Python (tools/vocab.py).
// Không phụ thuộc DOM để có thể chạy unit test trực tiếp bằng Node.

export const PASS_MARK = 0.7;
export const HARD_WINDOW_DAYS = 14;
export const HARD_LIMIT = 30;
export const DAILY_LIMIT = 20;
export const DUOLINGO_LIMIT = 30;
export const LEARN_LIMIT = 35;

export const BOX_INTERVAL_DAYS = { 1: 1, 2: 2, 3: 4, 4: 8, 5: 16 };
export const VERDICT_SCORE = { correct: 1, close: 0.5, wrong: 0, pending: null };
export const VERDICT_META = {
  correct: { title: "Chính xác!", symbol: "✓", color: "var(--correct)" },
  close: { title: "Gần đúng", symbol: "◐", color: "var(--close)" },
  wrong: { title: "Chưa đúng", symbol: "✕", color: "var(--wrong)" },
  pending: { title: "Chờ chấm", symbol: "⧗", color: "var(--pending)" },
};

// ───────────── Ngày & Lộ trình (bắt đầu Thứ 2, 02/11/2026) ─────────────

export function startOfDay(date) {
  const d = date instanceof Date ? date : new Date(date);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function addDays(date, days) {
  const d = date instanceof Date ? date : new Date(date);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);
}

export function dayString(date) {
  const d = date instanceof Date ? date : new Date(date);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function shortDate(date) {
  const d = date instanceof Date ? date : new Date(date);
  return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export function parseDayString(dayStr) {
  if (!dayStr) return null;
  const [y, m, d] = dayStr.split("-").map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d);
}

export function weekdayShort(dayStr) {
  const d = parseDayString(dayStr);
  if (!d) return "";
  const wd = d.getDay(); // 0 = CN, 1 = T2 ... 6 = T7
  return wd === 0 ? "CN" : `T${wd + 1}`;
}

export const Roadmap = {
  startDate: new Date(2026, 10, 2), // 02/11/2026 (tháng 0-indexed)
  passMark: PASS_MARK,

  week(ofDate = new Date()) {
    const start = startOfDay(this.startDate).getTime();
    const target = startOfDay(ofDate).getTime();
    const days = Math.round((target - start) / 86_400_000);
    return days < 0 ? 0 : Math.floor(days / 7) + 1;
  },

  label(week) {
    return week === 0 ? "Từ cũ" : `Tuần ${week}`;
  },
};

// ───────────── Leitner 5 hộp (khớp Models.swift SRS.next & vocab.py next_box) ─────────────

export const SRS = {
  intervalDays: BOX_INTERVAL_DAYS,

  next(box, verdict, now = new Date()) {
    const dayMs = 86_400_000;
    const nowMs = now.getTime();
    if (verdict === "correct") {
      const b = Math.min(5, (box || 1) + 1);
      return { box: b, due: new Date(nowMs + BOX_INTERVAL_DAYS[b] * dayMs) };
    }
    if (verdict === "close") {
      return { box: box || 1, due: new Date(nowMs + dayMs) };
    }
    if (verdict === "wrong") {
      return { box: 1, due: new Date(nowMs + dayMs) };
    }
    return null; // pending
  },
};

export function worseVerdict(prev, current) {
  const rank = { wrong: 3, close: 2, correct: 1, pending: 0 };
  if (!prev) return current;
  return (rank[current] ?? 0) >= (rank[prev] ?? 0) ? current : prev;
}

// ───────────── Word helpers ─────────────

export function isWordKnown(w) {
  return Boolean(w.known_at);
}

export function isWordDue(w, now = new Date()) {
  if (isWordKnown(w)) return false;
  return new Date(w.due_at).getTime() <= now.getTime();
}

export function isWordDuolingo(w) {
  return w.source === "duolingo";
}

export function isLessonWord(w) {
  return w.source === "claude" || w.source === "auto";
}

// ───────────── Lịch ôn bậc thang (khớp ReviewPlan.swift & vocab.py) ─────────────

export const ReviewPlan = {
  day(week, offset) {
    return addDays(Roadmap.startDate, (week - 1) * 7 + offset);
  },

  checkpoints(week) {
    if (week < 1) return [];
    const block = (start) => {
      const date = this.day(week, start + 2);
      const firstDay = dayString(this.day(week, start));
      const lastDay = dayString(date);
      return makeCheckpoint({ kind: "block", week, date, firstDay, lastDay });
    };
    const sundayDate = this.day(week, 6);
    return [
      block(0),
      block(3),
      makeCheckpoint({
        kind: week % 2 === 0 ? "biweekly" : "weekly",
        week,
        date: sundayDate,
        firstDay: null,
        lastDay: null,
      }),
      makeCheckpoint({ kind: "hard", week, date: sundayDate, firstDay: null, lastDay: null }),
    ];
  },
};

export function acceptedKinds(kind) {
  if (kind === "block") return ["block", "weekly", "biweekly"];
  if (kind === "weekly") return ["weekly", "biweekly"];
  return [kind];
}

function makeCheckpoint({ kind, week, date, firstDay, lastDay }) {
  const weeks = kind === "biweekly" ? [week - 1, week] : kind === "hard" ? [] : [week];
  const title =
    kind === "block"
      ? `Ôn 3 ngày (${weekdayShort(firstDay)}–${weekdayShort(lastDay)})`
      : kind === "biweekly"
        ? `Ôn gộp tuần ${week - 1}–${week}`
        : kind === "hard"
          ? "Ôn từ khó"
          : `Kiểm tra tuần ${week}`;
  const shortDay = weekdayShort(dayString(date));
  const allowed = new Set(acceptedKinds(kind));
  const upperBound = kind === "hard" ? addDays(date, 7).getTime() : null;
  const dateMs = date.getTime();

  return {
    id: `${week}-${kind}-${Math.floor(dateMs / 1000)}`,
    kind,
    week,
    date,
    firstDay,
    lastDay,
    weeks,
    title,
    shortDay,
    contains(word) {
      if (isWordKnown(word) || kind === "hard") return false;
      if (firstDay && lastDay) return word.learned_on >= firstDay && word.learned_on <= lastDay;
      return weeks.includes(word.week);
    },
    matches(attempt) {
      if (!allowed.has(attempt.quiz_kind)) return false;
      const t = new Date(attempt.created_at).getTime();
      if (t < dateMs) return false;
      if (upperBound !== null && t >= upperBound) return false;
      return true;
    },
  };
}

export function isTestKind(kind) {
  return kind === "weekly" || kind === "biweekly";
}

// ───────────── Từ khó (khớp VocabStore.hardWords & vocab.py hard_word_ids) ─────────────

export function computeHardWords(words, attempts, asOfDate) {
  const endMs = asOfDate.getTime();
  const sinceMs = endMs - HARD_WINDOW_DAYS * 86_400_000;
  const latest = new Map();
  const errors = new Map();
  for (const a of attempts) {
    if (a.verdict === "pending") continue;
    const t = new Date(a.created_at).getTime();
    if (t < sinceMs || t >= endMs) continue;
    if (!latest.has(a.word_id)) latest.set(a.word_id, a.verdict);
    if (a.verdict === "wrong" || a.verdict === "close") {
      errors.set(a.word_id, (errors.get(a.word_id) ?? 0) + 1);
    }
  }
  return words
    .filter((w) => {
      if (isWordKnown(w)) return false;
      const last = latest.get(w.id);
      if (!last) return false;
      return last === "wrong" || last === "close" || (errors.get(w.id) ?? 0) >= 2;
    })
    .sort((a, b) => {
      const diff = (errors.get(b.id) ?? 0) - (errors.get(a.id) ?? 0);
      if (diff !== 0) return diff;
      return a.word < b.word ? -1 : a.word > b.word ? 1 : 0;
    })
    .slice(0, HARD_LIMIT);
}

// ───────────── Chấm bài trên máy (khớp LocalGrader.swift v1.13) ─────────────

const FILLER_PREFIXES = ["su ", "viec ", "cai ", "mot ", "la ", "duoc "];
const NEGATION_TOKENS = new Set(["khong", "chua", "dung", "chang", "khoi"]);

export const LocalGrader = {
  normalizeVi(s) {
    let t = (s || "")
      .toLowerCase()
      .replace(/đ/g, "d")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");
    t = t.replace(/[^a-z0-9]/g, " ").trim().replace(/\s+/g, " ");
    let changed = true;
    while (changed) {
      changed = false;
      for (const p of FILLER_PREFIXES) {
        if (t.startsWith(p) && t.length > p.length) {
          t = t.slice(p.length);
          changed = true;
        }
      }
    }
    return t;
  },

  normalizeEn(s) {
    const folded = (s || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[’‘ʼ`]/g, "'");
    return folded.replace(/[^a-z0-9'-]/g, " ").trim().replace(/\s+/g, " ");
  },

  alnumOnly(s) {
    return (s || "").replace(/[^a-z0-9]/g, "");
  },

  hasNegation(normalizedVi) {
    return normalizedVi.split(" ").some((tok) => NEGATION_TOKENS.has(tok));
  },

  containsPhrase(haystack, needle) {
    return ` ${haystack} `.includes(` ${needle} `);
  },

  isSubsequence(short, long) {
    const longWords = long.split(" ");
    let idx = 0;
    for (const w of short.split(" ")) {
      const found = longWords.indexOf(w, idx);
      if (found === -1) return false;
      idx = found + 1;
    }
    return true;
  },

  levenshtein(a, b) {
    if (!a.length) return b.length;
    if (!b.length) return a.length;
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    let cur = new Array(b.length + 1).fill(0);
    for (let i = 1; i <= a.length; i++) {
      cur[0] = i;
      for (let j = 1; j <= b.length; j++) {
        cur[j] =
          a[i - 1] === b[j - 1]
            ? prev[j - 1]
            : 1 + Math.min(prev[j - 1], prev[j], cur[j - 1]);
      }
      [prev, cur] = [cur, prev];
    }
    return prev[b.length];
  },

  similarity(a, b) {
    const longest = Math.max(a.length, b.length);
    if (longest === 0) return 1;
    return 1 - this.levenshtein(a, b) / longest;
  },

  candidates(word) {
    const parts = (word.meaning_vi || "").split(/[,;/]/);
    const raw = [word.meaning_vi || "", ...parts, ...(word.accepted || [])];
    return [...new Set(raw.map((x) => this.normalizeVi(x)).filter(Boolean))];
  },

  gradeMeaning(answer, word) {
    const a = this.normalizeVi(answer);
    if (!a) return { verdict: "wrong", graded_by: "local", feedback: null };
    const correct = { verdict: "correct", graded_by: "local", feedback: null };
    for (const cand of this.candidates(word)) {
      if (a === cand) return correct;
      if (cand.length >= 4 && this.similarity(a, cand) >= 0.8) return correct;
      const negationMismatch = this.hasNegation(a) && !this.hasNegation(cand);
      if (!negationMismatch && cand.length >= 3 && this.containsPhrase(a, cand)) return correct;
      if (a.length >= 3 && this.containsPhrase(cand, a) && a.length / cand.length >= 0.6) return correct;
      if (!negationMismatch && a.includes(" ") && this.isSubsequence(a, cand) && a.length / cand.length >= 0.6) {
        return correct;
      }
    }
    return null;
  },

  gradeSpelling(answer, word) {
    const a = this.normalizeEn(answer);
    const target = this.normalizeEn(word.word);
    const answerKey = this.alnumOnly(a);
    const targetKey = this.alnumOnly(target);
    if (!answerKey || !targetKey) {
      return { verdict: "wrong", graded_by: "local", feedback: null };
    }
    const variants = [target, target.startsWith("to ") ? target.slice(3) : `to ${target}`];
    const variantKeys = variants.map((v) => this.alnumOnly(v)).filter(Boolean);
    if (variantKeys.includes(answerKey)) {
      return { verdict: "correct", graded_by: "local", feedback: null };
    }
    const distance = Math.min(...variantKeys.map((k) => this.levenshtein(answerKey, k)));
    const allowed = targetKey.length >= 8 ? 2 : targetKey.length >= 4 ? 1 : 0;
    if (distance <= allowed) {
      return {
        verdict: "close",
        graded_by: "local",
        feedback: `Đúng từ nhưng sai chính tả: ${word.word}`,
      };
    }
    return { verdict: "wrong", graded_by: "local", feedback: null };
  },
};

// ───────────── Tiện ích mảng & định dạng ─────────────

export function shuffle(list) {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function makeQuizItems(words, direction) {
  if (direction === "en_vi") return words.map((word) => ({ id: crypto.randomUUID(), word, mode: "en_vi" }));
  if (direction === "vi_en") return words.map((word) => ({ id: crypto.randomUUID(), word, mode: "vi_en" }));
  return [
    ...words.map((word) => ({ id: crypto.randomUUID(), word, mode: "en_vi" })),
    ...shuffle(words).map((word) => ({ id: crypto.randomUUID(), word, mode: "vi_en" })),
  ];
}

export function formatRelativeTime(isoDate, now = new Date()) {
  const diffSec = Math.round((new Date(isoDate).getTime() - now.getTime()) / 1000);
  const abs = Math.abs(diffSec);
  const rtf = new Intl.RelativeTimeFormat("vi", { numeric: "auto" });
  if (abs < 60) return diffSec <= 0 ? "ngay bây giờ" : rtf.format(diffSec, "second");
  if (abs < 3600) return rtf.format(Math.round(diffSec / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(diffSec / 3600), "hour");
  return rtf.format(Math.round(diffSec / 86400), "day");
}

// ───────────── Dữ liệu mẫu (chế độ Demo khi chưa có config.js) ─────────────

export function createDemoWords(now = new Date()) {
  const week = Roadmap.week(now);
  const today = dayString(now);
  const due = new Date(now.getTime() - 60_000).toISOString();
  const make = (id, word, ipa, pos, meaning_vi, accepted, keywords, example_en, example_vi) => ({
    id,
    word,
    ipa,
    pos,
    meaning_vi,
    accepted,
    keywords,
    example_en,
    example_vi,
    week,
    learned_on: today,
    source: "auto",
    box: 1,
    due_at: due,
    known_at: null,
    studied_at: null,
  });
  return [
    make("00000000-0000-4000-8000-000000000001", "deadline", "/ˈded.laɪn/", "noun", "hạn chót",
      ["hạn cuối", "thời hạn", "hạn nộp", "ngày phải xong"], ["hạn"],
      "The deadline is Friday.", "Hạn chót là thứ Sáu."),
    make("00000000-0000-4000-8000-000000000002", "fix", "/fɪks/", "verb", "sửa",
      ["sửa chữa", "khắc phục", "sửa lỗi", "xử lý"], ["sửa"],
      "Can you fix this bug today?", "Bạn sửa lỗi này trong hôm nay được không?"),
    make("00000000-0000-4000-8000-000000000003", "slow", "/sloʊ/", "adj", "chậm",
      ["chậm chạp", "ì", "lag", "chậm rì"], ["chậm"],
      "The app is slow today.", "Hôm nay app chạy chậm."),
    make("00000000-0000-4000-8000-000000000004", "save", "/seɪv/", "verb", "tiết kiệm",
      ["tiết kiệm", "lưu", "cứu", "để dành"], ["tiết kiệm", "lưu"],
      "It helps us save time.", "Nó giúp chúng ta tiết kiệm thời gian."),
    make("00000000-0000-4000-8000-000000000005", "suggest", "/səˈdʒest/", "verb", "đề xuất",
      ["gợi ý", "đề nghị", "đưa ra ý kiến"], ["gợi ý", "đề"],
      "I suggest we restart the server.", "Tôi đề xuất khởi động lại server."),
    make("00000000-0000-4000-8000-000000000006", "issue", "/ˈɪʃ.uː/", "noun", "vấn đề",
      ["sự cố", "lỗi", "trục trặc", "chuyện"], ["vấn đề", "sự cố"],
      "We have an issue with the login page.", "Trang đăng nhập đang có vấn đề."),
    make("00000000-0000-4000-8000-000000000007", "busy", "/ˈbɪz.i/", "adj", "bận",
      ["bận rộn", "bận bịu", "nhiều việc"], ["bận"],
      "I'm busy this afternoon.", "Chiều nay tôi bận."),
    make("00000000-0000-4000-8000-000000000008", "borrow", "/ˈbɒr.oʊ/", "verb", "mượn",
      ["vay", "mượn tạm"], ["mượn", "vay"],
      "Can I borrow your charger?", "Cho mình mượn sạc nhé?"),
  ];
}

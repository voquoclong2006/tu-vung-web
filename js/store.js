// Nguồn dữ liệu duy nhất của bản Web — khớp 100% VocabStore.swift v1.13:
// IndexedDB cache (không lo chạm ngưỡng 5MB của localStorage), outbox offline, single-flight flush + syncOverlay.

import {
  LocalGrader,
  ReviewPlan,
  Roadmap,
  SRS,
  addDays,
  computeHardWords,
  createDemoWords,
  dayString,
  isLessonWord,
  isTestKind,
  isWordDue,
  isWordDuolingo,
  isWordKnown,
  startOfDay,
  VERDICT_SCORE,
} from "./core.js";
import { APIError, SupabaseClient } from "./supabase.js";

const DB_NAME = "tuvung-web-cache";
const STORE_NAME = "kv";

function openCacheDB() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      resolve(null);
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) {
        req.result.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(key) {
  try {
    const db = await openCacheDB();
    if (!db) {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    }
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

async function idbSet(key, value) {
  try {
    const db = await openCacheDB();
    if (!db) {
      localStorage.setItem(key, JSON.stringify(value));
      return;
    }
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Bỏ qua lỗi ghi bộ nhớ đệm
  }
}

export class VocabStore {
  constructor(config = null) {
    this.words = [];
    this.attempts = [];
    this.isSyncing = false;
    this.clock = new Date();
    this.syncError = null;

    this._outbox = [];
    this._knownOutbox = [];
    this._studiedOutbox = [];
    this._attemptsSyncedAt = null;
    this._knownSyncError = null;
    this._outboxPromise = null;
    this._knownPromise = null;
    this._studiedPromise = null;
    this._syncOverlay = null;
    this._listeners = new Set();

    const url = config?.supabaseUrl?.trim();
    const key = config?.supabaseAnonKey?.trim();
    if (url && key && !url.includes("xxxxxxxx")) {
      this.client = new SupabaseClient(url, key);
      this.isDemo = false;
    } else {
      this.client = null;
      this.isDemo = true;
    }
  }

  get _cacheKey() {
    return this.isDemo ? "demo-cache-v1" : "cache-v1";
  }

  subscribe(fn) {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  _emit() {
    for (const fn of this._listeners) fn();
  }

  async init() {
    const cache = await idbGet(this._cacheKey);
    if (cache) {
      this.words = cache.words || [];
      this.attempts = cache.attempts || [];
      this._outbox = cache.outbox || [];
      this._knownOutbox = cache.knownOutbox || [];
      this._studiedOutbox = cache.studiedOutbox || [];
      this._attemptsSyncedAt = cache.attemptsSyncedAt || null;
    }
    if (this.isDemo && this.words.length === 0) {
      this.words = createDemoWords(this.clock);
    }
    this._emit();
  }

  _saveCache() {
    idbSet(this._cacheKey, {
      words: this.words,
      attempts: this.attempts,
      outbox: this._outbox,
      knownOutbox: this._knownOutbox,
      studiedOutbox: this._studiedOutbox,
      attemptsSyncedAt: this._attemptsSyncedAt,
    });
  }

  // ───────────── Đăng nhập ─────────────

  get isSignedIn() {
    return this.isDemo || Boolean(this.client?.session);
  }

  get email() {
    return this.client?.session?.email ?? null;
  }

  async signIn(email, password) {
    await this.client?.signIn(email, password);
    this._emit();
    await this.refresh();
  }

  async signUp(email, password) {
    const signedIn = (await this.client?.signUp(email, password)) ?? false;
    this._emit();
    if (signedIn) await this.refresh();
    return signedIn;
  }

  signOut() {
    this.client?.signOut();
    this._syncOverlay = null;
    this.words = [];
    this.attempts = [];
    this._outbox = [];
    this._knownOutbox = [];
    this._studiedOutbox = [];
    this._attemptsSyncedAt = null;
    this._knownSyncError = null;
    this.syncError = null;
    this._saveCache();
    this._emit();
  }

  // ───────────── Đồng bộ ─────────────

  refreshClock() {
    this.clock = new Date();
    this._emit();
  }

  async refresh() {
    this.clock = new Date();
    if (!this.client || !this.client.session || this.isSyncing) {
      this._emit();
      return;
    }
    this.isSyncing = true;
    this._emit();
    try {
      await this._flushOutbox();
      await this._flushKnown();
      await this._flushStudied();

      const startedAt = new Date();
      const keepFromMs = startedAt.getTime() - 120 * 86_400_000;
      const syncedMs = this._attemptsSyncedAt ? new Date(this._attemptsSyncedAt).getTime() - 86_400_000 : keepFromMs;
      const fetchFrom = new Date(Math.max(syncedMs, keepFromMs)).toISOString();

      this._syncOverlay = {
        boxDue: new Map(),
        accepted: new Map(),
        known: new Map(),
        studied: new Map(),
        attempts: [],
      };

      const [rawWords, fetched] = await Promise.all([
        this.client.selectAll("words", {
          select: "*",
          order: "learned_on.asc,word.asc,id.asc",
        }),
        this.client.selectAll("attempts", {
          select: "*",
          or: `(created_at.gte.${fetchFrom},graded_at.gte.${fetchFrom})`,
          order: "created_at.desc,id.desc",
        }),
      ]);

      const seenIds = new Set();
      this.words = rawWords.filter((w) => {
        if (seenIds.has(w.id)) return false;
        seenIds.add(w.id);
        return true;
      });

      const overlay = this._syncOverlay;
      this._syncOverlay = null;
      if (overlay) this._applySyncOverlay(overlay);
      this._applyPendingKnown();
      this._applyPendingOutbox();

      const byId = new Map();
      for (const a of this.attempts) {
        if (new Date(a.created_at).getTime() >= keepFromMs) byId.set(a.id, a);
      }
      for (const a of fetched) byId.set(a.id, a);
      if (overlay) {
        for (const a of overlay.attempts) byId.set(a.id, a);
      }
      for (const item of this._outbox) byId.set(item.attempt.id, item.attempt);
      this.attempts = [...byId.values()].sort(
        (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
      );
      this._attemptsSyncedAt = startedAt.toISOString();
      this.clock = new Date();
      this.syncError = this._knownSyncError;
      this._saveCache();
    } catch (err) {
      if (err instanceof APIError && err.type === "noSession") {
        this.syncError = null;
      } else {
        this.syncError = err?.message || String(err);
      }
    } finally {
      this._syncOverlay = null;
      this.isSyncing = false;
      this._emit();
    }
  }

  _flushOutbox() {
    if (!this.client || this._outbox.length === 0) return Promise.resolve();
    if (this._outboxPromise) return this._outboxPromise;
    let p;
    p = (async () => {
      while (this._outbox.length > 0) {
        const item = this._outbox[0];
        try {
          await this.client.insert("attempts", [item.attempt]);
          if (item.box !== null && item.box !== undefined && item.dueAt) {
            await this.client.update("words", item.attempt.word_id, { box: item.box, due_at: item.dueAt });
          }
          if (item.acceptAnswer) {
            await this.client.rpc("append_accepted", {
              p_word_id: item.attempt.word_id,
              p_answer: item.acceptAnswer,
            });
          }
        } catch (err) {
          if (!(err instanceof APIError && err.isPermanentClientError)) throw err;
        }
        this._outbox = this._outbox.filter((x) => x.attempt.id !== item.attempt.id);
        this._saveCache();
      }
    })().finally(() => {
      if (this._outboxPromise === p) this._outboxPromise = null;
    });
    this._outboxPromise = p;
    return p;
  }

  _flushKnown() {
    if (!this.client || this._knownOutbox.length === 0) return Promise.resolve();
    if (this._knownPromise) return this._knownPromise;
    let p;
    p = (async () => {
      while (this._knownOutbox.length > 0) {
        const patch = this._knownOutbox[0];
        try {
          await this.client.update("words", patch.wordId, { known_at: patch.knownAt });
          this._knownSyncError = null;
        } catch (err) {
          if (err instanceof APIError && err.isPermanentClientError) {
            this._knownSyncError = null;
          } else {
            this._knownSyncError = `Chưa lưu được "Đã biết": ${err?.message || err}`;
            this.syncError = this._knownSyncError;
            this._emit();
            return;
          }
        }
        this._knownOutbox = this._knownOutbox.filter(
          (x) => !(x.wordId === patch.wordId && x.knownAt === patch.knownAt)
        );
        this._saveCache();
      }
    })().finally(() => {
      if (this._knownPromise === p) this._knownPromise = null;
    });
    this._knownPromise = p;
    return p;
  }

  _flushStudied() {
    if (!this.client || this._studiedOutbox.length === 0) return Promise.resolve();
    if (this._studiedPromise) return this._studiedPromise;
    let p;
    p = (async () => {
      while (this._studiedOutbox.length > 0) {
        const id = this._studiedOutbox[0];
        try {
          await this.client.update("words", id, { studied_at: new Date().toISOString() });
        } catch (err) {
          if (!(err instanceof APIError && err.isPermanentClientError)) return;
        }
        this._studiedOutbox = this._studiedOutbox.filter((x) => x !== id);
        this._saveCache();
      }
    })().finally(() => {
      if (this._studiedPromise === p) this._studiedPromise = null;
    });
    this._studiedPromise = p;
    return p;
  }

  _applySyncOverlay(overlay) {
    const byId = new Map(this.words.map((w) => [w.id, w]));
    for (const [id, change] of overlay.boxDue) {
      const w = byId.get(id);
      if (w) {
        w.box = change.box;
        w.due_at = change.dueAt;
      }
    }
    for (const [id, answers] of overlay.accepted) {
      const w = byId.get(id);
      if (!w) continue;
      w.accepted = w.accepted || [];
      for (const ans of answers) {
        if (!w.accepted.some((a) => LocalGrader.normalizeVi(a) === LocalGrader.normalizeVi(ans))) {
          w.accepted.push(ans);
        }
      }
    }
    for (const [id, knownAt] of overlay.known) {
      const w = byId.get(id);
      if (w) w.known_at = knownAt;
    }
    for (const [id, studiedAt] of overlay.studied) {
      const w = byId.get(id);
      if (w && !w.studied_at) w.studied_at = studiedAt;
    }
  }

  _applyPendingKnown() {
    const byId = new Map(this.words.map((w) => [w.id, w]));
    for (const patch of this._knownOutbox) {
      const w = byId.get(patch.wordId);
      if (w) w.known_at = patch.knownAt;
    }
    const nowIso = new Date().toISOString();
    for (const id of this._studiedOutbox) {
      const w = byId.get(id);
      if (w && !w.studied_at) w.studied_at = nowIso;
    }
  }

  _applyPendingOutbox() {
    const byId = new Map(this.words.map((w) => [w.id, w]));
    for (const item of this._outbox) {
      const w = byId.get(item.attempt.word_id);
      if (!w) continue;
      if (item.box !== null && item.box !== undefined && item.dueAt) {
        w.box = item.box;
        w.due_at = item.dueAt;
      }
      if (item.acceptAnswer) {
        w.accepted = w.accepted || [];
        if (!w.accepted.some((a) => LocalGrader.normalizeVi(a) === LocalGrader.normalizeVi(item.acceptAnswer))) {
          w.accepted.push(item.acceptAnswer);
        }
      }
    }
  }

  // ───────────── Thao tác dữ liệu ─────────────

  wordById(id) {
    return this.words.find((w) => w.id === id) || null;
  }

  isKnown(word) {
    const live = this.wordById(word.id);
    return isWordKnown(live || word);
  }

  get knownCount() {
    return this.words.filter(isWordKnown).length;
  }

  markStudied(word) {
    const live = this.wordById(word.id);
    if (!live || live.studied_at) return;
    const nowIso = new Date().toISOString();
    live.studied_at = nowIso;
    if (this._syncOverlay) this._syncOverlay.studied.set(word.id, nowIso);
    if (!this.isDemo) {
      if (!this._studiedOutbox.includes(word.id)) this._studiedOutbox.push(word.id);
      this._flushStudied().catch(() => {});
    }
    this._saveCache();
    this._emit();
  }

  setKnown(word, known) {
    const live = this.wordById(word.id);
    if (!live) return;
    const value = known ? new Date().toISOString() : null;
    live.known_at = value;
    if (this._syncOverlay) this._syncOverlay.known.set(word.id, value);
    if (!this.isDemo) {
      this._knownOutbox = this._knownOutbox.filter((x) => x.wordId !== word.id);
      this._knownOutbox.push({ wordId: word.id, knownAt: value });
      this._flushKnown().catch(() => {});
    }
    this._saveCache();
    this._emit();
  }

  async grade(answer, word, mode) {
    if (mode === "vi_en") return LocalGrader.gradeSpelling(answer, word);
    const local = LocalGrader.gradeMeaning(answer, word);
    if (local) return local;
    if (!this.client || this.isDemo) {
      return { verdict: "pending", graded_by: "local", feedback: "Gia sư sẽ chấm câu này ở buổi học sau." };
    }
    try {
      const r = await this.client.invoke("grade", {
        word: word.word,
        meaning_vi: word.meaning_vi,
        accepted: word.accepted || [],
        example_en: word.example_en || null,
        answer,
      });
      return {
        verdict: r.verdict,
        graded_by: r.graded_by || "ai",
        feedback: r.feedback || null,
      };
    } catch {
      return {
        verdict: "pending",
        graded_by: "local",
        feedback: "Chưa chấm được ngay, gia sư sẽ chấm ở buổi học sau.",
      };
    }
  }

  record({ word, mode, kind, answer, result, srsBox = null, srsVerdict = null, updateSRS = true }) {
    const now = new Date();
    const nowIso = now.toISOString();
    const attempt = {
      id: crypto.randomUUID(),
      word_id: word.id,
      mode,
      quiz_kind: kind,
      week: word.week,
      answer,
      verdict: result.verdict,
      graded_by: result.graded_by,
      feedback: result.feedback || null,
      created_at: nowIso,
      graded_at: result.verdict === "pending" ? null : nowIso,
    };
    this.attempts.unshift(attempt);
    if (this._syncOverlay) this._syncOverlay.attempts.push(attempt);

    const item = { attempt, box: null, dueAt: null, acceptAnswer: null };
    const live = this.wordById(word.id);
    if (updateSRS && live) {
      const baseBox = srsBox ?? live.box;
      const effectiveVerdict = srsVerdict ?? result.verdict;
      const next = SRS.next(baseBox, effectiveVerdict, now);
      if (next) {
        const dueIso = next.due.toISOString();
        live.box = next.box;
        live.due_at = dueIso;
        item.box = next.box;
        item.dueAt = dueIso;
        if (this._syncOverlay) this._syncOverlay.boxDue.set(word.id, { box: next.box, dueAt: dueIso });
      }
    }

    const typed = (answer || "").trim();
    if (mode === "en_vi" && result.verdict === "correct" && result.graded_by !== "local" && typed && live) {
      live.accepted = live.accepted || [];
      if (!live.accepted.some((a) => LocalGrader.normalizeVi(a) === LocalGrader.normalizeVi(typed))) {
        live.accepted.push(typed);
        item.acceptAnswer = typed;
        if (this._syncOverlay) {
          const list = this._syncOverlay.accepted.get(word.id) || [];
          list.push(typed);
          this._syncOverlay.accepted.set(word.id, list);
        }
      }
    }

    if (!this.isDemo) {
      this._outbox.push(item);
      this._flushOutbox().catch(() => {});
    }
    this._saveCache();
    this._emit();
  }

  // ───────────── Số liệu cho giao diện ─────────────

  get currentWeek() {
    return Roadmap.week(this.clock);
  }

  get availableWeeks() {
    return [...new Set(this.words.map((w) => w.week))].sort((a, b) => a - b);
  }

  wordsInWeek(week) {
    return this.words.filter((w) => w.week === week);
  }

  reviewWordsInWeek(week) {
    return this.words.filter((w) => w.week === week && !isWordKnown(w));
  }

  get pendingWordIds() {
    const latest = new Map();
    for (const a of this.attempts) {
      if (!latest.has(a.word_id)) latest.set(a.word_id, a.verdict);
    }
    const out = new Set();
    for (const [id, v] of latest) {
      if (v === "pending") out.add(id);
    }
    return out;
  }

  get dueWords() {
    const pending = this.pendingWordIds;
    return this.words
      .filter((w) => isWordDue(w, this.clock) && !isWordDuolingo(w) && !pending.has(w.id))
      .sort((a, b) => new Date(a.due_at).getTime() - new Date(b.due_at).getTime());
  }

  get hasDuolingo() {
    return this.words.some(isWordDuolingo);
  }

  get duolingoDue() {
    const pending = this.pendingWordIds;
    return this.words
      .filter((w) => isWordDue(w, this.clock) && isWordDuolingo(w) && !pending.has(w.id))
      .sort((a, b) => new Date(a.due_at).getTime() - new Date(b.due_at).getTime());
  }

  get newWords() {
    const since = dayString(addDays(this.clock, -6));
    const answered = new Set(this.attempts.map((a) => a.word_id));
    return this.words
      .filter(
        (w) =>
          isLessonWord(w) &&
          !isWordKnown(w) &&
          !w.studied_at &&
          w.learned_on >= since &&
          !answered.has(w.id)
      )
      .sort((a, b) => {
        if (a.learned_on !== b.learned_on) return a.learned_on < b.learned_on ? -1 : 1;
        return a.word < b.word ? -1 : a.word > b.word ? 1 : 0;
      });
  }

  get pendingCount() {
    return this.attempts.filter((a) => a.verdict === "pending").length;
  }

  get masteredCount() {
    return this.words.filter((w) => w.box >= 4 || isWordKnown(w)).length;
  }

  weeklyScore(week) {
    const known = new Set(this.words.filter(isWordKnown).map((w) => w.id));
    const seen = new Set();
    const latest = [];
    for (const a of this.attempts) {
      if (a.week !== week || !isTestKind(a.quiz_kind) || known.has(a.word_id)) continue;
      const key = `${a.word_id}-${a.mode}`;
      if (!seen.has(key)) {
        seen.add(key);
        latest.push(a);
      }
    }
    const graded = latest.map((a) => VERDICT_SCORE[a.verdict]).filter((s) => s !== null && s !== undefined);
    if (!graded.length) return null;
    const sum = graded.reduce((acc, s) => acc + s, 0);
    return { score: sum / graded.length, graded: graded.length, pending: latest.length - graded.length };
  }

  // ───────────── Lịch ôn ─────────────

  wordsForCheckpoint(checkpoint) {
    if (checkpoint.kind === "hard") return computeHardWords(this.words, this.attempts, checkpoint.date);
    return this.words.filter((w) => checkpoint.contains(w));
  }

  remainingWords(checkpoint) {
    const answered = new Set();
    for (const a of this.attempts) {
      if (checkpoint.matches(a)) answered.add(a.word_id);
    }
    return this.wordsForCheckpoint(checkpoint).filter((w) => !answered.has(w.id));
  }

  statusOf(checkpoint) {
    const ids = new Set(this.wordsForCheckpoint(checkpoint).map((w) => w.id));
    const answered = new Set();
    for (const a of this.attempts) {
      if (checkpoint.matches(a)) answered.add(a.word_id);
    }
    const superset = [...ids].every((id) => answered.has(id));
    if (checkpoint.kind === "hard" && answered.size > 0 && superset) return "done";
    if (ids.size === 0) return checkpoint.date.getTime() > this.clock.getTime() ? "upcoming" : "empty";
    if (superset) return "done";
    const todayMs = startOfDay(this.clock).getTime();
    const cpMs = checkpoint.date.getTime();
    if (cpMs > todayMs) return "upcoming";
    return cpMs === todayMs ? "due" : "overdue";
  }

  scoreOf(checkpoint) {
    const ids = new Set(this.wordsForCheckpoint(checkpoint).map((w) => w.id));
    const seen = new Set();
    const scores = [];
    for (const a of this.attempts) {
      if (!checkpoint.matches(a)) continue;
      if (checkpoint.kind !== "hard" && !ids.has(a.word_id)) continue;
      const key = `${a.word_id}-${a.mode}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const s = VERDICT_SCORE[a.verdict];
      if (s !== null && s !== undefined) scores.push(s);
    }
    if (!scores.length) return null;
    return scores.reduce((acc, s) => acc + s, 0) / scores.length;
  }

  get recentCheckpoints() {
    const w = this.currentWeek;
    return [...ReviewPlan.checkpoints(w - 1), ...ReviewPlan.checkpoints(w)];
  }

  get focusCheckpoint() {
    const all = this.recentCheckpoints;
    const today = all.find((c) => this.statusOf(c) === "due");
    if (today) return today;
    for (let i = all.length - 1; i >= 0; i--) {
      if (this.statusOf(all[i]) === "overdue") return all[i];
    }
    const upcoming = all.find((c) => c.date.getTime() > this.clock.getTime());
    if (upcoming) return upcoming;
    return ReviewPlan.checkpoints(this.currentWeek + 1)[0] || null;
  }

  get streak() {
    const days = new Set(this.attempts.map((a) => dayString(new Date(a.created_at))));
    let day = startOfDay(this.clock);
    if (!days.has(dayString(day))) day = addDays(day, -1);
    let count = 0;
    while (days.has(dayString(day))) {
      count += 1;
      day = addDays(day, -1);
    }
    return count;
  }

  lastAttempt(word) {
    return this.attempts.find((a) => a.word_id === word.id) || null;
  }
}

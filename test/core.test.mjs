import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  LocalGrader,
  ReviewPlan,
  Roadmap,
  SRS,
  computeHardWords,
  worseVerdict,
} from "../js/core.js";
import { VocabStore } from "../js/store.js";

function makeWord(w, opts = {}) {
  return {
    id: opts.id || crypto.randomUUID(),
    word: w,
    meaning_vi: opts.meaning_vi || "nghĩa",
    accepted: opts.accepted || [],
    keywords: [],
    week: opts.week ?? 6,
    learned_on: opts.learned_on || "2026-12-07",
    source: opts.source || "auto",
    box: opts.box ?? 4,
    due_at: opts.due_at || new Date(Date.now() - 3600_000).toISOString(),
    known_at: opts.known_at || null,
    studied_at: opts.studied_at || null,
  };
}

test("LocalGrader spelling parity with Swift v1.13", () => {
  assert.equal(LocalGrader.gradeSpelling("cafe", makeWord("café")).verdict, "correct");
  assert.equal(LocalGrader.gradeSpelling("fiance", makeWord("fiancé")).verdict, "correct");
  assert.equal(LocalGrader.gradeSpelling("second hand", makeWord("second-hand")).verdict, "correct");
  assert.equal(LocalGrader.gradeSpelling("it’s sunny", makeWord("it's sunny")).verdict, "correct");
  assert.equal(LocalGrader.gradeSpelling("relax", makeWord("to relax")).verdict, "correct");
  assert.equal(LocalGrader.gradeSpelling("relaxe", makeWord("to relax")).verdict, "close");
  assert.equal(LocalGrader.gradeSpelling("247", makeWord("24/7")).verdict, "correct");
  assert.equal(LocalGrader.gradeSpelling("abc", makeWord("24/7")).verdict, "wrong");
});

test("LocalGrader meaning & negation guard parity with Swift v1.13", () => {
  const cold = makeWord("cold", { meaning_vi: "lạnh", accepted: ["lạnh", "rét"] });
  assert.equal(LocalGrader.gradeMeaning("lạnh", cold)?.verdict, "correct");
  assert.equal(LocalGrader.gradeMeaning("trời rất lạnh", cold)?.verdict, "correct");
  assert.equal(LocalGrader.gradeMeaning("không lạnh", cold), null);

  const welcome = makeWord("you're welcome", {
    meaning_vi: "không có gì",
    accepted: ["không có gì", "không sao"],
  });
  assert.equal(LocalGrader.gradeMeaning("không có gì", welcome)?.verdict, "correct");
  assert.equal(LocalGrader.gradeMeaning("không có gì đâu", welcome)?.verdict, "correct");
});

test("Roadmap & Checkpoint.matches parity with Swift v1.13 and vocab.py", () => {
  assert.equal(Roadmap.week(new Date(2026, 10, 1)), 0);
  assert.equal(Roadmap.week(new Date(2026, 10, 2)), 1);
  assert.equal(Roadmap.week(new Date(2026, 11, 10)), 6);

  const w5 = ReviewPlan.checkpoints(5);
  const block1 = w5[0];
  const weekly5 = w5[2];
  const hard5 = w5[3];
  const w6 = ReviewPlan.checkpoints(6);
  const biweekly6 = w6[2];
  const hard6 = w6[3];

  const wid = crypto.randomUUID();
  const att = (kind, ms) => ({
    id: crypto.randomUUID(),
    word_id: wid,
    mode: "en_vi",
    quiz_kind: kind,
    week: 5,
    answer: "a",
    verdict: "correct",
    graded_by: "local",
    created_at: new Date(ms).toISOString(),
  });

  assert.equal(block1.matches(att("weekly", weekly5.date.getTime() + 3600_000)), true);
  assert.equal(block1.matches(att("biweekly", biweekly6.date.getTime() + 3600_000)), true);
  assert.equal(block1.matches(att("daily", weekly5.date.getTime() + 3600_000)), false);
  assert.equal(weekly5.matches(att("block", block1.date.getTime() + 3600_000)), false);
  assert.equal(weekly5.matches(att("biweekly", biweekly6.date.getTime() + 3600_000)), true);
  assert.equal(hard5.matches(att("hard", hard5.date.getTime() + 2 * 86_400_000)), true);
  assert.equal(hard5.matches(att("hard", hard6.date.getTime() + 3600_000)), false);
  assert.equal(hard6.matches(att("hard", hard6.date.getTime() + 3600_000)), true);
});

test("VocabStore SRS, two-direction worst verdict, retry non-promotion, and pending exclusion", async () => {
  const store = new VocabStore(null); // Demo mode
  await store.init();
  assert.equal(store.isDemo, true);
  const w = store.words[0];
  const startBox = w.box;

  store.record({
    word: w,
    mode: "en_vi",
    kind: "daily",
    answer: w.meaning_vi,
    result: { verdict: "correct", graded_by: "local", feedback: null },
    srsBox: startBox,
    srsVerdict: "correct",
    updateSRS: true,
  });
  assert.equal(store.wordById(w.id).box, 2);

  // Second direction in same session: should NOT double-jump to box 3
  store.record({
    word: w,
    mode: "vi_en",
    kind: "daily",
    answer: w.word,
    result: { verdict: "correct", graded_by: "local", feedback: null },
    srsBox: startBox,
    srsVerdict: worseVerdict("correct", "correct"),
    updateSRS: true,
  });
  assert.equal(store.wordById(w.id).box, 2);

  // Wrong in 2nd direction drops to box 1
  store.record({
    word: w,
    mode: "vi_en",
    kind: "daily",
    answer: "nope",
    result: { verdict: "wrong", graded_by: "local", feedback: null },
    srsBox: startBox,
    srsVerdict: worseVerdict("correct", "wrong"),
    updateSRS: true,
  });
  assert.equal(store.wordById(w.id).box, 1);

  // Retry (updateSRS: false) must NOT promote
  store.record({
    word: w,
    mode: "vi_en",
    kind: "daily",
    answer: w.word,
    result: { verdict: "correct", graded_by: "local", feedback: null },
    updateSRS: false,
  });
  assert.equal(store.wordById(w.id).box, 1);

  // Pending word excluded from dueWords
  const w2 = store.words[1];
  assert.equal(store.dueWords.some((x) => x.id === w2.id), true);
  store.record({
    word: w2,
    mode: "en_vi",
    kind: "daily",
    answer: "chưa rõ",
    result: { verdict: "pending", graded_by: "local", feedback: null },
    updateSRS: false,
  });
  assert.equal(store.dueWords.some((x) => x.id === w2.id), false);
});

test("Real backup data parity check against vocab.py week 1 & week 6", (t) => {
  const backupDir = path.resolve(import.meta.dirname, "../../data/backup");
  const wordsPath = path.join(backupDir, "words.json");
  const attemptsPath = path.join(backupDir, "attempts.json");
  if (!fs.existsSync(wordsPath) || !fs.existsSync(attemptsPath)) {
    t.skip("Không có data/backup cục bộ (môi trường CI)");
    return;
  }
  const words = JSON.parse(fs.readFileSync(wordsPath, "utf8"));
  const attempts = JSON.parse(fs.readFileSync(attemptsPath, "utf8"))
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

  const store = new VocabStore(null);
  store.words = words;
  store.attempts = attempts;
  store.clock = new Date(2026, 11, 10, 16, 0, 0);

  // Week 1: all 4 checkpoints done (matching vocab.py plan --week 1)
  const w1 = ReviewPlan.checkpoints(1);
  assert.deepEqual(
    w1.map((c) => store.statusOf(c)),
    ["done", "done", "done", "done"]
  );

  // Week 6: T4 09/12 has 103 words, CN 13/12 biweekly has 297 words, hard has <= 30
  const w6 = ReviewPlan.checkpoints(6);
  assert.equal(store.wordsForCheckpoint(w6[0]).length, 103);
  assert.equal(store.wordsForCheckpoint(w6[2]).length, 297);
  const hard6 = computeHardWords(words, attempts, w6[3].date);
  assert.ok(hard6.length > 0 && hard6.length <= 30);
});

test("VocabStore empty flush does not deadlock subsequent outbox/known/studied flushes", async () => {
  const inserted = [];
  const updated = [];
  const store = new VocabStore({ supabaseUrl: "https://example.supabase.co", supabaseAnonKey: "pub_key" });
  store.client = {
    session: { userId: "u1" },
    async insert(tbl, rows) { inserted.push([tbl, rows]); },
    async update(tbl, id, vals) { updated.push([tbl, id, vals]); },
    async rpc() {},
  };
  store.isDemo = false;
  const w = makeWord("testword", { box: 1 });
  store.words = [w];

  // Empty flushes first (just like initial refresh()!)
  await store._flushOutbox();
  await store._flushKnown();
  await store._flushStudied();

  // Subsequent mutations MUST flush immediately, never stuck on a stale resolved promise
  store.record({
    word: w,
    mode: "en_vi",
    kind: "daily",
    answer: "nghĩa",
    result: { verdict: "correct", graded_by: "local", feedback: null },
  });
  await store._flushOutbox();
  assert.equal(store._outbox.length, 0);
  assert.equal(inserted.length, 1);

  store.setKnown(w, true);
  await store._flushKnown();
  assert.equal(store._knownOutbox.length, 0);

  store.markStudied(w);
  await store._flushStudied();
  assert.equal(store._studiedOutbox.length, 0);
  assert.ok(updated.length >= 3);
});


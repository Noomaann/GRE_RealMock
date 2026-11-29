import test from 'node:test';
import assert from 'node:assert/strict';
import { GREQuestion } from '../types/gre';
import {
  buildHeatmapCalendar,
  computeDailyStreakStats,
  createDefaultDailyWorkStore,
  DAILY_BATCH_SIZE,
  DAILY_TARGET_ACCURACY,
  getHeatmapLevel,
  normalizeDailyWorkStore,
  recordDailyWorkRound,
  sampleRandomDailyQuestions,
  shiftDateKey,
  summarizeDailyScopeLabel,
} from './dailyWork';

function makeMockQuestion(idx: number, section = 'quant-1'): GREQuestion {
  return {
    _id: `q-${section}-${idx}`,
    type: 'mcq',
    content: `<p>Unique GRE math question stem #${idx} about prime integer divisibility.</p>`,
    options: [
      { content: '1' },
      { content: '2' },
      { content: '3' },
      { content: '4' },
      { content: '5' },
    ],
    correctAnswerIndices: [0],
    correctAnswerFraction: null,
    blanks: null,
    section,
    difficulty: 3,
  };
}

function deterministicRng(seed = 42): () => number {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

test('sampleRandomDailyQuestions returns 20 unique questions and prioritizes unseen IDs on Round 2', () => {
  const pool = Array.from({ length: 50 }, (_, i) => makeMockQuestion(i + 1));
  const round1 = sampleRandomDailyQuestions(pool, DAILY_BATCH_SIZE, [], deterministicRng(1));
  assert.equal(round1.length, 20);
  const round1Ids = new Set(round1.map((q) => q._id));
  assert.equal(round1Ids.size, 20);

  // Round 2 excludes Round 1 IDs -> should draw 20 completely fresh unseen questions
  const round2 = sampleRandomDailyQuestions(
    pool,
    DAILY_BATCH_SIZE,
    Array.from(round1Ids),
    deterministicRng(2)
  );
  assert.equal(round2.length, 20);
  for (const q of round2) {
    assert.equal(round1Ids.has(q._id), false, 'Round 2 should prioritize unseen questions');
  }

  // Round 3 has only 10 unseen left -> takes all 10 unseen + 10 recycled to complete 20
  const seenAfterR2 = [...round1Ids, ...round2.map((q) => q._id)];
  const round3 = sampleRandomDailyQuestions(pool, DAILY_BATCH_SIZE, seenAfterR2, deterministicRng(3));
  assert.equal(round3.length, 20);
  const unseenSet = new Set(pool.map((q) => q._id).filter((id) => !seenAfterR2.includes(id)));
  const round3Ids = new Set(round3.map((q) => q._id));
  assert.equal(round3Ids.size, 20);
  for (const id of unseenSet) {
    assert.equal(round3Ids.has(id), true, 'All remaining unseen questions should appear first');
  }
});

test('sampleRandomDailyQuestions gracefully returns entire pool when fewer than 20 exist', () => {
  const smallPool = Array.from({ length: 7 }, (_, i) => makeMockQuestion(i + 1));
  const picked = sampleRandomDailyQuestions(smallPool, DAILY_BATCH_SIZE, [], deterministicRng(7));
  assert.equal(picked.length, 7);
});

test('recordDailyWorkRound enforces >= 90% completion, preserves completion, and isolates quant vs verbal', () => {
  let store = createDefaultDailyWorkStore();
  const today = '2026-04-12';

  // Round 1: 85% (17/20) -> NOT completed yet
  store = recordDailyWorkRound(store, {
    domain: 'quant',
    dateKey: today,
    attemptId: 'att-1',
    roundNumber: 1,
    correctCount: 17,
    totalQuestions: 20,
    accuracyPercent: 85,
    completedAt: '2026-04-12T10:00:00.000Z',
    topicLabels: ['Number Properties'],
    mode: 'untimed',
    questionIds: ['q1', 'q2'],
  });

  assert.equal(store.quant.days[today].completed, false);
  assert.equal(store.quant.days[today].bestAccuracy, 85);
  assert.equal(store.quant.days[today].rounds.length, 1);
  assert.equal(getHeatmapLevel(store.quant.days[today]), 1);
  assert.equal(store.verbal.days[today], undefined, 'Verbal state must stay completely isolated');

  // Round 2: 90% (18/20) -> COMPLETED!
  store = recordDailyWorkRound(store, {
    domain: 'quant',
    dateKey: today,
    attemptId: 'att-2',
    roundNumber: 2,
    correctCount: 18,
    totalQuestions: 20,
    accuracyPercent: DAILY_TARGET_ACCURACY,
    completedAt: '2026-04-12T10:25:00.000Z',
    topicLabels: ['Number Properties'],
    mode: 'untimed',
    questionIds: ['q3', 'q4'],
  });

  assert.equal(store.quant.days[today].completed, true);
  assert.equal(store.quant.days[today].bestAccuracy, 90);
  assert.equal(store.quant.days[today].rounds.length, 2);
  assert.equal(store.quant.days[today].seenQuestionIds.length, 4);
  assert.equal(getHeatmapLevel(store.quant.days[today]), 3);

  // Bonus Round 3: 75% -> day remains COMPLETED and bestAccuracy stays 90%
  store = recordDailyWorkRound(store, {
    domain: 'quant',
    dateKey: today,
    attemptId: 'att-3',
    roundNumber: 3,
    correctCount: 15,
    totalQuestions: 20,
    accuracyPercent: 75,
    completedAt: '2026-04-12T11:00:00.000Z',
    topicLabels: ['Number Properties'],
    mode: 'timed',
    questionIds: ['q5'],
  });

  assert.equal(store.quant.days[today].completed, true);
  assert.equal(store.quant.days[today].bestAccuracy, 90);
  assert.equal(store.quant.days[today].rounds.length, 3);
});

test('computeDailyStreakStats calculates current streak, yesterday grace period, and longest streak', () => {
  const today = '2026-04-15';
  let store = createDefaultDailyWorkStore();

  const addPass = (dateKey: string, id: string) => {
    store = recordDailyWorkRound(store, {
      domain: 'quant',
      dateKey,
      attemptId: id,
      roundNumber: 1,
      correctCount: 19,
      totalQuestions: 20,
      accuracyPercent: 95,
      completedAt: `${dateKey}T12:00:00.000Z`,
      topicLabels: ['Number Properties'],
      mode: 'untimed',
      questionIds: [],
    });
  };

  // Older 4-day streak (Apr 1..Apr 4)
  addPass('2026-04-01', 'a1');
  addPass('2026-04-02', 'a2');
  addPass('2026-04-03', 'a3');
  addPass('2026-04-04', 'a4');

  // Recent 2-day streak ending yesterday (Apr 13, Apr 14)
  addPass(shiftDateKey(today, -2), 'b1');
  addPass(shiftDateKey(today, -1), 'b2');

  const statsBeforeToday = computeDailyStreakStats(store.quant.days, today);
  assert.equal(statsBeforeToday.currentStreak, 2, 'Grace period keeps yesterday streak active');
  assert.equal(statsBeforeToday.longestStreak, 4);
  assert.equal(statsBeforeToday.passedDays, 6);

  // Passing today extends current streak to 3
  addPass(today, 'b3');
  const statsAfterToday = computeDailyStreakStats(store.quant.days, today);
  assert.equal(statsAfterToday.currentStreak, 3);
  assert.equal(statsAfterToday.longestStreak, 4);
  assert.equal(statsAfterToday.passedDays, 7);
});

test('buildHeatmapCalendar produces 52 Sun-Sat columns with accurate intensity levels and month headers', () => {
  const today = '2026-04-15';
  let store = createDefaultDailyWorkStore();
  store = recordDailyWorkRound(store, {
    domain: 'verbal',
    dateKey: today,
    attemptId: 'v1',
    roundNumber: 1,
    correctCount: 20,
    totalQuestions: 20,
    accuracyPercent: 100,
    completedAt: '2026-04-15T09:00:00.000Z',
    topicLabels: ['Text Completion — Single Blank (1-Blank)'],
    mode: 'untimed',
    questionIds: [],
  });

  const cal = buildHeatmapCalendar(store.verbal.days, today, 52);
  assert.equal(cal.weeks.length, 52);
  for (const col of cal.weeks) {
    assert.equal(col.length, 7);
  }
  const allCells = cal.weeks.flat();
  const todayCell = allCells.find((c) => c.dateKey === today);
  assert.ok(todayCell, 'Today cell must exist in heatmap');
  assert.equal(todayCell!.isToday, true);
  assert.equal(todayCell!.level, 4, '100% pass should render highest emerald intensity');
  assert.ok(cal.monthLabels.length >= 11, 'Should include month labels across the 52-week span');
});

test('summarizeDailyScopeLabel accurately describes single topic, full pillar, and full domain', () => {
  assert.equal(
    summarizeDailyScopeLabel('quant', ['quant-number-properties']),
    'Number Properties'
  );
  assert.equal(
    summarizeDailyScopeLabel('quant', [
      'quant-number-properties',
      'quant-fractions-ratios',
      'quant-percentages-interest',
      'quant-exponents-roots',
    ]),
    'Full Arithmetic (4 topics)'
  );
  assert.equal(
    summarizeDailyScopeLabel('verbal', [
      'verbal-tc-single',
      'verbal-tc-double',
      'verbal-tc-triple',
      'verbal-se',
      'verbal-rc-single',
      'verbal-rc-cr',
      'verbal-rc-multi',
      'verbal-rc-select-passage',
    ]),
    'All Verbal (8 topics)'
  );
});

test('normalizeDailyWorkStore cleanly recovers from null or partial storage objects', () => {
  const recovered = normalizeDailyWorkStore(null);
  assert.deepEqual(recovered.quant.selectedTopicIds, ['quant-number-properties']);
  assert.deepEqual(recovered.verbal.selectedTopicIds, ['verbal-tc-single']);
});

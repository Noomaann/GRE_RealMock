import test from 'node:test';
import assert from 'node:assert/strict';
import { GREQuestion } from '../types/gre';
import {
  buildHeatmapCalendar,
  computeDailyPoolFreshness,
  computeDailyStreakStats,
  createDefaultDailyWorkStore,
  DAILY_BATCH_SIZE,
  DAILY_TARGET_ACCURACY,
  getHeatmapLevel,
  normalizeDailyWorkStore,
  recordDailyWorkRound,
  resetDailySeenHistory,
  sampleFreshDailyQuestions,
  sampleRandomDailyQuestions,
  shiftDateKey,
  summarizeDailyScopeLabel,
} from './dailyWork';
import { getQuestionDedupKey } from './topicClassifier';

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
  assert.deepEqual(recovered.quant.seenHistoryIds, []);
});

test('sampleFreshDailyQuestions never repeats across multiple days until 100% of unique pool is exhausted, then avoids immediate previous round', () => {
  const pool = Array.from({ length: 60 }, (_, i) => makeMockQuestion(i + 1));
  let store = createDefaultDailyWorkStore();
  const allPickedIds = new Set<string>();

  // Day 1, Day 2, Day 3: 3 x 20 = 60 completely brand-new unique questions with ZERO overlap
  const dates = ['2026-05-01', '2026-05-02', '2026-05-03'];
  let lastRoundIds = new Set<string>();

  dates.forEach((dateKey, idx) => {
    const freshnessBefore = computeDailyPoolFreshness(pool, store.quant);
    assert.equal(freshnessBefore.unseenUnique, 60 - idx * 20);

    const round = sampleFreshDailyQuestions(
      pool,
      store.quant,
      DAILY_BATCH_SIZE,
      [],
      deterministicRng(100 + idx)
    );
    assert.equal(round.length, 20);

    for (const q of round) {
      assert.equal(
        allPickedIds.has(q._id),
        false,
        `Day ${idx + 1} repeated previously seen question ${q._id}`
      );
      allPickedIds.add(q._id);
    }

    lastRoundIds = new Set(round.map((q) => q._id));
    store = recordDailyWorkRound(store, {
      domain: 'quant',
      dateKey,
      attemptId: `att-day-${idx + 1}`,
      roundNumber: 1,
      correctCount: 19,
      totalQuestions: 20,
      accuracyPercent: 95,
      completedAt: `${dateKey}T10:00:00.000Z`,
      topicLabels: ['Number Properties'],
      mode: 'untimed',
      questionIds: round.map((q) => q._id),
    });
  });

  assert.equal(allPickedIds.size, 60);
  assert.equal(computeDailyPoolFreshness(pool, store.quant).unseenUnique, 0);

  // Day 4 (new cycle after 100% exhaustion): MUST NOT immediately repeat Day 3's 20 questions!
  const day4Round = sampleFreshDailyQuestions(
    pool,
    store.quant,
    DAILY_BATCH_SIZE,
    [],
    deterministicRng(200)
  );
  assert.equal(day4Round.length, 20);
  for (const q of day4Round) {
    assert.equal(
      lastRoundIds.has(q._id),
      false,
      `New cycle should avoid immediately repeating Day 3 question ${q._id}`
    );
  }
});

test('sampleFreshDailyQuestions excludes cross-month duplicate stems and respects softExcludeIds on relaunch', () => {
  // 25 unique questions + 10 cross-month clones with different _ids but identical stems
  const uniques = Array.from({ length: 40 }, (_, i) => makeMockQuestion(i + 1));
  const clones = uniques.slice(0, 20).map((q, idx) => ({
    ...q,
    _id: `clone-month2-${idx + 1}`,
  }));
  const pool = [...uniques, ...clones];

  let store = createDefaultDailyWorkStore();
  // Practice the first 20 original IDs
  store = recordDailyWorkRound(store, {
    domain: 'quant',
    dateKey: '2026-05-10',
    attemptId: 'att-clone-1',
    roundNumber: 1,
    correctCount: 18,
    totalQuestions: 20,
    accuracyPercent: 90,
    completedAt: '2026-05-10T10:00:00.000Z',
    topicLabels: ['Number Properties'],
    mode: 'untimed',
    questionIds: uniques.slice(0, 20).map((q) => q._id),
  });

  const freshness = computeDailyPoolFreshness(pool, store.quant);
  assert.equal(freshness.totalUnique, 40, 'Cross-month clones must not inflate unique count');
  assert.equal(freshness.unseenUnique, 20, 'Practicing originals must mark clones seen too');

  // Next round MUST draw the remaining 20 truly unseen questions — ZERO clones of Q1..Q20!
  const round2 = sampleFreshDailyQuestions(pool, store.quant, 20, [], deterministicRng(301));
  assert.equal(round2.length, 20);
  const practicedStems = new Set(uniques.slice(0, 20).map((q) => getQuestionDedupKey(q)));
  for (const q of round2) {
    assert.equal(
      practicedStems.has(getQuestionDedupKey(q)),
      false,
      `Clone ${q._id} with already-seen stem must not be drawn as fresh`
    );
  }

  // Exiting without submitting + relaunching (softExcludeIds) should draw fresh different questions
  const freshStore = createDefaultDailyWorkStore();
  const launch1 = sampleFreshDailyQuestions(uniques, freshStore.quant, 20, [], deterministicRng(401));
  const launch1Ids = launch1.map((q) => q._id);
  const launch2 = sampleFreshDailyQuestions(
    uniques,
    freshStore.quant,
    20,
    launch1Ids,
    deterministicRng(402)
  );
  const launch1Set = new Set(launch1Ids);
  for (const q of launch2) {
    assert.equal(launch1Set.has(q._id), false, 'Relaunching after exit should serve different fresh questions');
  }
});

test('getQuestionDedupKey keeps distinct RC questions sharing a long passage separate while deduplicating true clones', () => {
  const longPassage =
    '<p>' +
    'Historians of nineteenth-century agriculture have long debated whether mechanized reaping diffused rapidly because of labor scarcity or credit expansion across frontier counties. '.repeat(
      4
    ) +
    '</p>';
  const rcQ1: GREQuestion = {
    ...makeMockQuestion(1, 'verbal-1'),
    content: longPassage,
    optiontopcontent: '<p>The primary purpose of the passage is to</p>',
  };
  const rcQ2: GREQuestion = {
    ...makeMockQuestion(2, 'verbal-1'),
    content: longPassage,
    optiontopcontent: '<p>The author mentions credit expansion primarily in order to</p>',
  };
  const rcQ1Clone: GREQuestion = {
    ...rcQ1,
    _id: 'rc-q1-clone-other-month',
  };

  assert.notEqual(
    getQuestionDedupKey(rcQ1),
    getQuestionDedupKey(rcQ2),
    'Two different questions on the same long RC passage must have distinct dedup keys'
  );
  assert.equal(
    getQuestionDedupKey(rcQ1),
    getQuestionDedupKey(rcQ1Clone),
    'Identical RC question in another month must share the same dedup key'
  );
});

test('resetDailySeenHistory resets seen pool while preserving heatmap & streak and persists across normalization', () => {
  let store = createDefaultDailyWorkStore();
  store = recordDailyWorkRound(store, {
    domain: 'quant',
    dateKey: '2026-05-12',
    attemptId: 'att-r1',
    roundNumber: 1,
    correctCount: 19,
    totalQuestions: 20,
    accuracyPercent: 95,
    completedAt: '2026-05-12T10:00:00.000Z',
    topicLabels: ['Number Properties'],
    mode: 'untimed',
    questionIds: ['q-quant-1-1', 'q-quant-1-2'],
  });
  assert.equal(store.quant.seenHistoryIds?.length, 2);

  const resetStore = resetDailySeenHistory(store, 'quant');
  assert.deepEqual(resetStore.quant.seenHistoryIds, []);
  assert.deepEqual(resetStore.quant.seenCounts, {});
  assert.equal(resetStore.quant.days['2026-05-12'].completed, true, 'Heatmap day must stay intact');

  // Must survive reload/normalization without re-backfilling from `days`
  const reloaded = normalizeDailyWorkStore(JSON.parse(JSON.stringify(resetStore)));
  assert.deepEqual(reloaded.quant.seenHistoryIds, []);
  assert.deepEqual(reloaded.quant.seenCounts, {});
  assert.equal(reloaded.quant.days['2026-05-12'].completed, true);
});

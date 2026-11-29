import {
  DailyDomainDayRecord,
  DailyWorkDomain,
  DailyWorkRoundRecord,
  DailyWorkStore,
  GREQuestion,
  GRETest,
} from '../types/gre';
import { MONTH_CONFIGS } from './greLogic';
import {
  classifyQuestionTopic,
  getQuestionDedupKey,
  RC_SINGLE_LATEST_LIMIT,
  selectLatestRcSingleQuestions,
  TOPIC_CATEGORIES,
  TopicCategoryDef,
} from './topicClassifier';

export const DAILY_TARGET_ACCURACY = 90;
export const DAILY_BATCH_SIZE = 20;

export const QUANT_DAILY_PILLARS = [
  'Arithmetic',
  'Algebra',
  'Geometry',
  'Data Analysis',
] as const;

export const VERBAL_DAILY_PILLARS = [
  'Text Completion & Sentence Equivalence',
  'Reading Comprehension & Critical Reasoning',
] as const;

export function getCategoriesForDailyDomain(domain: DailyWorkDomain): TopicCategoryDef[] {
  return TOPIC_CATEGORIES.filter((c) => c.domain === domain).sort((a, b) => a.order - b.order);
}

export function getPillarsForDailyDomain(domain: DailyWorkDomain): readonly string[] {
  return domain === 'quant' ? QUANT_DAILY_PILLARS : VERBAL_DAILY_PILLARS;
}

/**
 * Formats a Date into local calendar YYYY-MM-DD (never UTC-shifted).
 */
export function getLocalDateKey(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Parses a YYYY-MM-DD key at local noon to avoid DST boundary off-by-one shifts.
 */
export function parseLocalDateKey(dateKey: string): Date {
  const [y, m, d] = dateKey.split('-').map((n) => Number.parseInt(n, 10));
  return new Date(y, (m || 1) - 1, d || 1, 12, 0, 0, 0);
}

export function shiftDateKey(dateKey: string, deltaDays: number): string {
  const dt = parseLocalDateKey(dateKey);
  dt.setDate(dt.getDate() + deltaDays);
  return getLocalDateKey(dt);
}

export function formatReadableDate(dateKey: string): string {
  const dt = parseLocalDateKey(dateKey);
  return dt.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function createDefaultDailyWorkStore(): DailyWorkStore {
  return {
    quant: {
      selectedTopicIds: ['quant-number-properties'],
      days: {},
    },
    verbal: {
      selectedTopicIds: ['verbal-tc-single'],
      days: {},
    },
  };
}

/**
 * Normalizes a persisted store from localStorage or JSON backup so corrupt/partial
 * data can never break the Daily Work view.
 */
export function normalizeDailyWorkStore(raw: unknown): DailyWorkStore {
  const fallback = createDefaultDailyWorkStore();
  if (!raw || typeof raw !== 'object') return fallback;

  const obj = raw as Partial<DailyWorkStore>;
  const validQuantIds = new Set(getCategoriesForDailyDomain('quant').map((c) => c.id));
  const validVerbalIds = new Set(getCategoriesForDailyDomain('verbal').map((c) => c.id));

  const normalizeDomain = (
    state: DailyWorkStore['quant'] | undefined,
    validIds: Set<string>,
    defaultIds: string[]
  ) => {
    const selectedTopicIds = Array.isArray(state?.selectedTopicIds)
      ? state!.selectedTopicIds.filter((id) => typeof id === 'string' && validIds.has(id))
      : defaultIds;
    const days: Record<string, DailyDomainDayRecord> = {};
    if (state?.days && typeof state.days === 'object') {
      for (const [key, rec] of Object.entries(state.days)) {
        if (!rec || typeof rec !== 'object' || !/^\d{4}-\d{2}-\d{2}$/.test(key)) continue;
        const rounds = Array.isArray(rec.rounds) ? rec.rounds : [];
        const bestAccuracy =
          typeof rec.bestAccuracy === 'number'
            ? rec.bestAccuracy
            : rounds.reduce((m, r) => Math.max(m, r.accuracyPercent || 0), 0);
        const completed =
          Boolean(rec.completed) || rounds.some((r) => r.accuracyPercent >= DAILY_TARGET_ACCURACY);
        days[key] = {
          dateKey: key,
          rounds,
          bestAccuracy,
          completed,
          seenQuestionIds: Array.isArray(rec.seenQuestionIds) ? rec.seenQuestionIds : [],
        };
      }
    }
    return { selectedTopicIds, days };
  };

  return {
    quant: normalizeDomain(obj.quant, validQuantIds, fallback.quant.selectedTopicIds),
    verbal: normalizeDomain(obj.verbal, validVerbalIds, fallback.verbal.selectedTopicIds),
  };
}

/**
 * Categorizes all monthly GRE questions into their exact Topic Bank chapter buckets,
 * applying the Latest-250 RC MCQ limit to `verbal-rc-single` so Daily Work matches
 * the Topic Bank pool 1-to-1.
 */
export function buildDailyPoolByTopic(
  allTestsByMonth: Record<string, GRETest[]>
): Record<string, GREQuestion[]> {
  const buckets: Record<string, GREQuestion[]> = {};
  for (const cat of TOPIC_CATEGORIES) {
    if (cat.domain === 'quant' || cat.domain === 'verbal') {
      buckets[cat.id] = [];
    }
  }

  const rawRcSingle: { question: GREQuestion }[] = [];

  for (const m of MONTH_CONFIGS) {
    const tests = allTestsByMonth[m.id] || [];
    for (const t of tests) {
      (t.questions || []).forEach((q, idx) => {
        const enriched: GREQuestion = {
          ...q,
          monthId: q.monthId || m.id,
          monthLabel: q.monthLabel || m.label,
          testId: q.testId || t._id,
          testTitle: q.testTitle || t.title,
          testDate: q.testDate || t.testDate,
          questionIndex: q.questionIndex ?? idx,
        };
        const category = classifyQuestionTopic(enriched);
        if (category.domain !== 'quant' && category.domain !== 'verbal') return;
        if (category.id === 'verbal-rc-single') {
          rawRcSingle.push({ question: enriched });
        } else if (buckets[category.id]) {
          buckets[category.id].push(enriched);
        }
      });
    }
  }

  buckets['verbal-rc-single'] = selectLatestRcSingleQuestions(
    rawRcSingle,
    RC_SINGLE_LATEST_LIMIT
  ).map((item) => item.question);

  return buckets;
}

/**
 * Fisher-Yates shuffle returning a new array without mutating input.
 */
function shuffleArray<T>(items: T[], rng: () => number): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Samples `count` (default 20) random unique questions from the selected topic pool.
 * - Prioritizes questions NOT yet seen in earlier rounds today (`excludeIds`),
 *   only recycling seen questions if fewer than `count` unseen questions remain.
 * - Prevents duplicate question IDs or identical dedup stems within the same batch.
 */
export function sampleRandomDailyQuestions(
  pool: GREQuestion[],
  count: number = DAILY_BATCH_SIZE,
  excludeIds: string[] = [],
  rng: () => number = Math.random
): GREQuestion[] {
  if (pool.length === 0 || count <= 0) return [];

  const excludeSet = new Set(excludeIds);
  const unseen: GREQuestion[] = [];
  const seen: GREQuestion[] = [];

  for (const q of pool) {
    if (excludeSet.has(q._id)) {
      seen.push(q);
    } else {
      unseen.push(q);
    }
  }

  const orderedCandidates = [...shuffleArray(unseen, rng), ...shuffleArray(seen, rng)];
  const picked: GREQuestion[] = [];
  const pickedIds = new Set<string>();
  const pickedDedupKeys = new Set<string>();

  // First pass: enforce both unique _id and unique stem dedup key
  for (const q of orderedCandidates) {
    if (picked.length >= count) break;
    const dedup = getQuestionDedupKey(q);
    if (pickedIds.has(q._id) || pickedDedupKeys.has(dedup)) continue;
    pickedIds.add(q._id);
    pickedDedupKeys.add(dedup);
    picked.push(q);
  }

  // Fallback pass if pool has fewer unique dedup keys than requested count
  if (picked.length < count) {
    for (const q of orderedCandidates) {
      if (picked.length >= count) break;
      if (pickedIds.has(q._id)) continue;
      pickedIds.add(q._id);
      picked.push(q);
    }
  }

  return picked;
}

/**
 * Summarizes selected topic IDs into a concise human-readable scope label, e.g.:
 * - "Number Properties"
 * - "Full Arithmetic (4 topics)"
 * - "All Quant (16 topics)"
 * - "Number Properties + 2 more"
 */
export function summarizeDailyScopeLabel(
  domain: DailyWorkDomain,
  selectedTopicIds: string[]
): string {
  const domainCats = getCategoriesForDailyDomain(domain);
  const selectedSet = new Set(selectedTopicIds);
  const selectedCats = domainCats.filter((c) => selectedSet.has(c.id));

  if (selectedCats.length === 0) {
    return domain === 'quant' ? 'No Quant Topics Selected' : 'No Verbal Topics Selected';
  }
  if (selectedCats.length === domainCats.length) {
    return domain === 'quant'
      ? `All Quant (${domainCats.length} topics)`
      : `All Verbal (${domainCats.length} topics)`;
  }
  if (selectedCats.length === 1) {
    return selectedCats[0].name;
  }

  // Check if selection equals one exact pillar
  const pillars = getPillarsForDailyDomain(domain);
  for (const pillar of pillars) {
    const pillarCats = domainCats.filter((c) => c.pillar === pillar);
    if (
      pillarCats.length === selectedCats.length &&
      pillarCats.every((c) => selectedSet.has(c.id))
    ) {
      return `Full ${pillar} (${pillarCats.length} topics)`;
    }
  }

  return `${selectedCats[0].name} + ${selectedCats.length - 1} more`;
}

/**
 * Records a completed Daily Work round into the store immutably.
 * Marks the day `completed = true` once ANY round reaches >= 90% accuracy,
 * and preserves `completed = true` even if the user later does a bonus round below 90%.
 */
export function recordDailyWorkRound(
  store: DailyWorkStore,
  params: {
    domain: DailyWorkDomain;
    dateKey: string;
    attemptId: string;
    roundNumber: number;
    correctCount: number;
    totalQuestions: number;
    accuracyPercent: number;
    completedAt: string;
    topicLabels: string[];
    mode: 'timed' | 'untimed';
    questionIds: string[];
  }
): DailyWorkStore {
  const domainState = store[params.domain];
  const existingDay = domainState.days[params.dateKey];
  const passed = params.accuracyPercent >= DAILY_TARGET_ACCURACY;

  const roundRecord: DailyWorkRoundRecord = {
    attemptId: params.attemptId,
    roundNumber: params.roundNumber,
    correctCount: params.correctCount,
    totalQuestions: params.totalQuestions,
    accuracyPercent: params.accuracyPercent,
    passed,
    completedAt: params.completedAt,
    topicLabels: params.topicLabels,
    mode: params.mode,
  };

  const mergedSeen = Array.from(
    new Set([...(existingDay?.seenQuestionIds || []), ...params.questionIds])
  );
  const nextRounds = [...(existingDay?.rounds || []), roundRecord];
  const nextBest = Math.max(existingDay?.bestAccuracy ?? 0, params.accuracyPercent);
  const nextCompleted = Boolean(existingDay?.completed) || passed;

  return {
    ...store,
    [params.domain]: {
      ...domainState,
      days: {
        ...domainState.days,
        [params.dateKey]: {
          dateKey: params.dateKey,
          rounds: nextRounds,
          bestAccuracy: nextBest,
          completed: nextCompleted,
          seenQuestionIds: mergedSeen,
        },
      },
    },
  };
}

export interface DailyStreakStats {
  currentStreak: number;
  longestStreak: number;
  passedDays: number;
  attemptedDays: number;
  totalRounds: number;
}

/**
 * Computes streak & cumulative stats for a domain's day map.
 * Current streak counts consecutive PASSED (>= 90%) days ending today,
 * OR ending yesterday if today hasn't been passed yet (standard LeetCode streak rule).
 */
export function computeDailyStreakStats(
  days: Record<string, DailyDomainDayRecord>,
  todayKey: string = getLocalDateKey()
): DailyStreakStats {
  const allEntries = Object.values(days);
  const passedDateKeys = allEntries
    .filter((d) => d.completed)
    .map((d) => d.dateKey)
    .sort();

  const passedSet = new Set(passedDateKeys);
  const passedDays = passedDateKeys.length;
  const attemptedDays = allEntries.filter((d) => d.rounds.length > 0).length;
  const totalRounds = allEntries.reduce((sum, d) => sum + d.rounds.length, 0);

  // Current streak
  let currentStreak = 0;
  let cursor = passedSet.has(todayKey) ? todayKey : shiftDateKey(todayKey, -1);
  while (passedSet.has(cursor)) {
    currentStreak += 1;
    cursor = shiftDateKey(cursor, -1);
  }

  // Longest historical streak
  let longestStreak = 0;
  let running = 0;
  let prevKey: string | null = null;
  for (const key of passedDateKeys) {
    if (prevKey && shiftDateKey(prevKey, 1) === key) {
      running += 1;
    } else {
      running = 1;
    }
    if (running > longestStreak) longestStreak = running;
    prevKey = key;
  }

  return {
    currentStreak,
    longestStreak,
    passedDays,
    attemptedDays,
    totalRounds,
  };
}

export type HeatmapIntensityLevel = 0 | 1 | 2 | 3 | 4;

export interface HeatmapCell {
  dateKey: string;
  dayOfWeek: number; // 0 (Sun) .. 6 (Sat)
  isFuture: boolean;
  isToday: boolean;
  level: HeatmapIntensityLevel;
  record: DailyDomainDayRecord | null;
}

export interface HeatmapMonthLabel {
  label: string;
  weekIndex: number;
}

export interface HeatmapCalendarData {
  weeks: HeatmapCell[][];
  monthLabels: HeatmapMonthLabel[];
  totalDaysShown: number;
}

export function getHeatmapLevel(record: DailyDomainDayRecord | null): HeatmapIntensityLevel {
  if (!record || record.rounds.length === 0) return 0;
  if (!record.completed) return 1; // Practiced today, still working toward >= 90%
  if (record.rounds.length >= 4 || record.bestAccuracy === 100) return 4;
  if (record.rounds.length >= 2) return 3;
  return 2; // Passed >= 90% on first set
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Builds a LeetCode-style contribution calendar ending on the Saturday of `endDateKey`'s week,
 * spanning `weekCount` full Sun–Sat columns (default 52 weeks).
 */
export function buildHeatmapCalendar(
  days: Record<string, DailyDomainDayRecord>,
  endDateKey: string = getLocalDateKey(),
  weekCount: number = 52
): HeatmapCalendarData {
  const safeWeeks = Math.max(4, weekCount);
  const endDate = parseLocalDateKey(endDateKey);
  const endDow = endDate.getDay(); // 0=Sun..6=Sat

  // End of the final column is the Saturday of endDate's week
  const gridEndKey = shiftDateKey(endDateKey, 6 - endDow);
  const totalSlots = safeWeeks * 7;
  const gridStartKey = shiftDateKey(gridEndKey, -(totalSlots - 1));

  const weeks: HeatmapCell[][] = [];
  const monthLabels: HeatmapMonthLabel[] = [];
  let lastMonthLabeled = -1;

  for (let w = 0; w < safeWeeks; w++) {
    const col: HeatmapCell[] = [];
    for (let d = 0; d < 7; d++) {
      const dateKey = shiftDateKey(gridStartKey, w * 7 + d);
      const isFuture = dateKey > endDateKey;
      const record = !isFuture ? days[dateKey] || null : null;
      col.push({
        dateKey,
        dayOfWeek: d,
        isFuture,
        isToday: dateKey === endDateKey,
        level: isFuture ? 0 : getHeatmapLevel(record),
        record,
      });
    }
    weeks.push(col);

    // Place month header when the month changes on a non-future day 1 inside the column
    const firstNonFutureDay = col.find((c) => !c.isFuture) || col[0];
    const colDate = parseLocalDateKey(firstNonFutureDay.dateKey);
    const monthIdx = colDate.getMonth();
    const firstDayCell = col.find(
      (c) => !c.isFuture && parseLocalDateKey(c.dateKey).getDate() === 1
    );

    if (w === 0) {
      monthLabels.push({ label: SHORT_MONTHS[monthIdx], weekIndex: w });
      lastMonthLabeled = monthIdx;
    } else if (firstDayCell) {
      const mIdx = parseLocalDateKey(firstDayCell.dateKey).getMonth();
      if (mIdx !== lastMonthLabeled) {
        // Avoid overlapping label if the previous label was placed right at week 0 and this is week 1
        if (monthLabels.length === 1 && w <= 1) {
          monthLabels[0] = { label: SHORT_MONTHS[mIdx], weekIndex: w };
        } else {
          monthLabels.push({ label: SHORT_MONTHS[mIdx], weekIndex: w });
        }
        lastMonthLabeled = mIdx;
      }
    }
  }

  return {
    weeks,
    monthLabels,
    totalDaysShown: totalSlots,
  };
}

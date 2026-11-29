import {
  DailyDomainDayRecord,
  DailyDomainState,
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
      seenHistoryIds: [],
      seenCounts: {},
    },
    verbal: {
      selectedTopicIds: ['verbal-tc-single'],
      days: {},
      seenHistoryIds: [],
      seenCounts: {},
    },
  };
}

/**
 * Normalizes a persisted store from localStorage or JSON backup so corrupt/partial
 * data can never break the Daily Work view. Also automatically backfills cross-day
 * seenHistoryIds and seenCounts from legacy `days` records when upgrading.
 */
export function normalizeDailyWorkStore(raw: unknown): DailyWorkStore {
  const fallback = createDefaultDailyWorkStore();
  if (!raw || typeof raw !== 'object') return fallback;

  const obj = raw as Partial<DailyWorkStore>;
  const validQuantIds = new Set(getCategoriesForDailyDomain('quant').map((c) => c.id));
  const validVerbalIds = new Set(getCategoriesForDailyDomain('verbal').map((c) => c.id));

  const normalizeDomain = (
    state: DailyDomainState | undefined,
    validIds: Set<string>,
    defaultIds: string[]
  ): DailyDomainState => {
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

    // Preserve explicit cross-day history if present; otherwise backfill chronologically from `days`
    let seenHistoryIds: string[] = [];
    const seenCounts: Record<string, number> = {};

    if (Array.isArray(state?.seenHistoryIds)) {
      const uniqueOrder = new Set<string>();
      for (const id of state.seenHistoryIds) {
        if (typeof id === 'string' && id) {
          if (uniqueOrder.has(id)) uniqueOrder.delete(id);
          uniqueOrder.add(id);
        }
      }
      seenHistoryIds = Array.from(uniqueOrder);
    }

    if (state?.seenCounts && typeof state.seenCounts === 'object') {
      for (const [id, count] of Object.entries(state.seenCounts)) {
        if (typeof id === 'string' && typeof count === 'number' && count > 0) {
          seenCounts[id] = Math.floor(count);
        }
      }
    }

    // Backfill from `days` ONLY for legacy stores that didn't have `seenHistoryIds` yet
    if (!Array.isArray(state?.seenHistoryIds) && Object.keys(seenCounts).length === 0) {
      const sortedDateKeys = Object.keys(days).sort();
      const orderSet = new Set<string>();
      for (const dk of sortedDateKeys) {
        for (const qId of days[dk].seenQuestionIds) {
          if (typeof qId !== 'string' || !qId) continue;
          if (orderSet.has(qId)) orderSet.delete(qId);
          orderSet.add(qId);
          seenCounts[qId] = (seenCounts[qId] || 0) + 1;
        }
      }
      seenHistoryIds = Array.from(orderSet);
    } else {
      // Ensure every ID in seenHistoryIds has at least count 1
      for (const id of seenHistoryIds) {
        if (!seenCounts[id]) seenCounts[id] = 1;
      }
    }

    return { selectedTopicIds, days, seenHistoryIds, seenCounts };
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

export interface DailyPoolFreshness {
  totalUnique: number;
  unseenUnique: number;
  practicedUnique: number;
}

/**
 * Deduplicates a pool by canonical question signature (`getQuestionDedupKey`) while
 * aggregating cross-month clone seen counts and most-recent seen order from `domainState`.
 */
function buildCanonicalPoolMeta(
  pool: GREQuestion[],
  seenHistoryIds: string[],
  seenCounts: Record<string, number>,
  softExcludeIds: string[] = []
) {
  const lastSeenRankById = new Map<string, number>();
  seenHistoryIds.forEach((id, idx) => {
    lastSeenRankById.set(id, idx);
  });

  const softExcludeIdSet = new Set(softExcludeIds);

  // Aggregate seenCount, lastSeenRank, and softExclude across all clones sharing a dedupKey
  const dedupMeta = new Map<
    string,
    {
      representative: GREQuestion;
      seenCount: number;
      lastSeenRank: number;
      softExcluded: boolean;
    }
  >();

  for (const q of pool) {
    const dedupKey = getQuestionDedupKey(q);
    const idCount = seenCounts[q._id] || (lastSeenRankById.has(q._id) ? 1 : 0);
    const idRank = lastSeenRankById.has(q._id) ? lastSeenRankById.get(q._id)! : -1;
    const isSoft = softExcludeIdSet.has(q._id);

    const existing = dedupMeta.get(dedupKey);
    if (!existing) {
      dedupMeta.set(dedupKey, {
        representative: q,
        seenCount: idCount,
        lastSeenRank: idRank,
        softExcluded: isSoft,
      });
    } else {
      existing.seenCount += idCount;
      if (idRank > existing.lastSeenRank) {
        existing.lastSeenRank = idRank;
      }
      if (isSoft) {
        existing.softExcluded = true;
      }
    }
  }

  return Array.from(dedupMeta.values());
}

/**
 * Computes how many truly unique questions exist in the selected pool vs how many
 * remain completely brand-new (never practiced in any previous Daily Work round or day).
 */
export function computeDailyPoolFreshness(
  pool: GREQuestion[],
  domainState: Pick<DailyDomainState, 'seenHistoryIds' | 'seenCounts' | 'days'>
): DailyPoolFreshness {
  const seenHistoryIds = domainState.seenHistoryIds || [];
  const seenCounts = domainState.seenCounts || {};

  // Fallback ONLY if caller passed a legacy state where seenHistoryIds is undefined
  let effectiveHistory = seenHistoryIds;
  let effectiveCounts = seenCounts;
  if (
    !Array.isArray(domainState.seenHistoryIds) &&
    Object.keys(effectiveCounts).length === 0 &&
    domainState.days
  ) {
    const order: string[] = [];
    const counts: Record<string, number> = {};
    for (const dk of Object.keys(domainState.days).sort()) {
      for (const id of domainState.days[dk].seenQuestionIds || []) {
        order.push(id);
        counts[id] = (counts[id] || 0) + 1;
      }
    }
    effectiveHistory = order;
    effectiveCounts = counts;
  }

  const canonical = buildCanonicalPoolMeta(pool, effectiveHistory, effectiveCounts);
  let unseenUnique = 0;
  for (const item of canonical) {
    if (item.seenCount === 0) unseenUnique += 1;
  }
  return {
    totalUnique: canonical.length,
    unseenUnique,
    practicedUnique: canonical.length - unseenUnique,
  };
}

/**
 * Core non-repeating sampler for Daily Work:
 * 1. Deduplicates cross-month identical stems so clones never sneak in as "new".
 * 2. Always picks 100% truly unseen questions first (across ALL rounds and ALL days).
 * 3. Deprioritizes `softExcludeIds` (e.g. an unsubmitted round the user just exited) so
 *    clicking Start again immediately yields a different fresh set.
 * 4. Only after 100% of unique questions in the selected pool have been practiced does it
 *    start a new cycle — picking least-practiced & oldest-seen questions first while pushing
 *    the immediately previous round's questions to the very back.
 */
export function sampleFreshDailyQuestions(
  pool: GREQuestion[],
  domainState: Pick<DailyDomainState, 'seenHistoryIds' | 'seenCounts' | 'days'>,
  count: number = DAILY_BATCH_SIZE,
  softExcludeIds: string[] = [],
  rng: () => number = Math.random
): GREQuestion[] {
  if (pool.length === 0 || count <= 0) return [];

  let seenHistoryIds = domainState.seenHistoryIds || [];
  let seenCounts = domainState.seenCounts || {};
  if (
    !Array.isArray(domainState.seenHistoryIds) &&
    Object.keys(seenCounts).length === 0 &&
    domainState.days
  ) {
    const order: string[] = [];
    const counts: Record<string, number> = {};
    for (const dk of Object.keys(domainState.days).sort()) {
      for (const id of domainState.days[dk].seenQuestionIds || []) {
        order.push(id);
        counts[id] = (counts[id] || 0) + 1;
      }
    }
    seenHistoryIds = order;
    seenCounts = counts;
  }

  const canonical = buildCanonicalPoolMeta(pool, seenHistoryIds, seenCounts, softExcludeIds);

  // Bucket 0: Never practiced & not just launched
  const freshPrimary = canonical.filter((c) => c.seenCount === 0 && !c.softExcluded);
  // Bucket 1: Never practiced but shown in an unsubmitted just-exited launch
  const freshSoftExcluded = canonical.filter((c) => c.seenCount === 0 && c.softExcluded);

  const ordered: GREQuestion[] = [
    ...shuffleArray(freshPrimary, rng).map((c) => c.representative),
    ...shuffleArray(freshSoftExcluded, rng).map((c) => c.representative),
  ];

  // Bucket 2+: Already practiced (only reached once ALL unseen unique questions are exhausted)
  if (ordered.length < count) {
    const practiced = canonical.filter((c) => c.seenCount > 0);

    // Group by seenCount ascending so least-practiced questions always cycle before more-practiced ones
    const byCount = new Map<number, typeof practiced>();
    for (const item of practiced) {
      const arr = byCount.get(item.seenCount) || [];
      arr.push(item);
      byCount.set(item.seenCount, arr);
    }

    const sortedCounts = Array.from(byCount.keys()).sort((a, b) => a - b);
    for (const seenCnt of sortedCounts) {
      const group = byCount.get(seenCnt)!;
      // Sort oldest-last-seen -> newest-last-seen
      group.sort((a, b) => a.lastSeenRank - b.lastSeenRank);

      // Push the most-recently-seen slice (the previous round's questions) to the very back
      // so consecutive rounds never immediately repeat when cycling a small pool.
      const cooldownSize =
        group.length > count ? Math.min(count, group.length - count) : Math.floor(group.length / 2);
      const olderPool = group.slice(0, group.length - cooldownSize);
      const recentCooldown = group.slice(group.length - cooldownSize);

      // Further separate softExcluded inside olderPool so exiting+restarting still refreshes
      const olderNonSoft = olderPool.filter((c) => !c.softExcluded);
      const olderSoft = olderPool.filter((c) => c.softExcluded);

      ordered.push(
        ...shuffleArray(olderNonSoft, rng).map((c) => c.representative),
        ...shuffleArray(olderSoft, rng).map((c) => c.representative),
        ...shuffleArray(recentCooldown, rng).map((c) => c.representative)
      );
    }
  }

  return ordered.slice(0, count);
}

/**
 * Samples `count` (default 20) random unique questions from the selected topic pool.
 * - Prioritizes questions NOT yet seen (`excludeIds`, ordered oldest -> newest),
 *   excluding by both `_id` and canonical `dedupKey` so cross-month duplicates never sneak in.
 * - Only recycles seen questions (oldest first) if fewer than `count` unseen unique questions remain.
 */
export function sampleRandomDailyQuestions(
  pool: GREQuestion[],
  count: number = DAILY_BATCH_SIZE,
  excludeIds: string[] = [],
  rng: () => number = Math.random
): GREQuestion[] {
  const seenCounts: Record<string, number> = {};
  for (const id of excludeIds) {
    seenCounts[id] = (seenCounts[id] || 0) + 1;
  }
  return sampleFreshDailyQuestions(
    pool,
    { seenHistoryIds: excludeIds, seenCounts, days: {} },
    count,
    [],
    rng
  );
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

  // Update cross-day ordered history (move newly practiced IDs to the tail) & seen counts
  const historyOrder = new Set<string>(domainState.seenHistoryIds || []);
  const nextSeenCounts: Record<string, number> = { ...(domainState.seenCounts || {}) };
  for (const qId of params.questionIds) {
    if (!qId) continue;
    if (historyOrder.has(qId)) historyOrder.delete(qId);
    historyOrder.add(qId);
    nextSeenCounts[qId] = (nextSeenCounts[qId] || 0) + 1;
  }

  return {
    ...store,
    [params.domain]: {
      ...domainState,
      seenHistoryIds: Array.from(historyOrder),
      seenCounts: nextSeenCounts,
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

/**
 * Resets only the seen-question history for a domain (preserving the user's heatmap,
 * streaks, and past round records) so they can start a clean fresh cycle on demand.
 */
export function resetDailySeenHistory(
  store: DailyWorkStore,
  domain: DailyWorkDomain
): DailyWorkStore {
  const domainState = store[domain];
  return {
    ...store,
    [domain]: {
      ...domainState,
      seenHistoryIds: [],
      seenCounts: {},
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

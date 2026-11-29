import React, { useMemo, useState } from 'react';
import {
  DailyWorkDomain,
  DailyWorkStore,
  GREQuestion,
  TestAttempt,
} from '../types/gre';
import {
  buildHeatmapCalendar,
  computeDailyPoolFreshness,
  computeDailyStreakStats,
  DAILY_BATCH_SIZE,
  DAILY_TARGET_ACCURACY,
  formatReadableDate,
  getCategoriesForDailyDomain,
  getLocalDateKey,
  getPillarsForDailyDomain,
  HeatmapCell,
  HeatmapIntensityLevel,
  summarizeDailyScopeLabel,
} from '../utils/dailyWork';
import {
  ArrowRight,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Flame,
  Play,
  RotateCcw,
  Target,
} from 'lucide-react';

interface DailyWorkViewProps {
  dailyWorkStore: DailyWorkStore;
  activeDomain: DailyWorkDomain;
  onChangeDomain: (domain: DailyWorkDomain) => void;
  poolByTopic: Record<string, GREQuestion[]>;
  attempts: TestAttempt[];
  onUpdateSelectedTopics: (domain: DailyWorkDomain, topicIds: string[]) => void;
  onStartDailyRound: (domain: DailyWorkDomain, mode: 'timed' | 'untimed') => void;
  onResetSeenHistory: (domain: DailyWorkDomain) => void;
  onInspectAttempt: (attempt: TestAttempt) => void;
}

const HEATMAP_LEVEL_CLASSES: Record<HeatmapIntensityLevel, string> = {
  0: 'bg-[#E9E6DE] dark:bg-[#1E2530]',
  1: 'bg-amber-300 dark:bg-amber-700/80',
  2: 'bg-emerald-400 dark:bg-emerald-700',
  3: 'bg-emerald-600 dark:bg-emerald-500',
  4: 'bg-emerald-800 dark:bg-emerald-400',
};

export const DailyWorkView: React.FC<DailyWorkViewProps> = ({
  dailyWorkStore,
  activeDomain,
  onChangeDomain,
  poolByTopic,
  attempts,
  onUpdateSelectedTopics,
  onStartDailyRound,
  onResetSeenHistory,
  onInspectAttempt,
}) => {
  const [practiceMode, setPracticeMode] = useState<'untimed' | 'timed'>('untimed');
  const todayKey = getLocalDateKey();

  const domainState = dailyWorkStore[activeDomain];
  const quantTodayDone = Boolean(dailyWorkStore.quant.days[todayKey]?.completed);
  const verbalTodayDone = Boolean(dailyWorkStore.verbal.days[todayKey]?.completed);

  const todayRecord = domainState.days[todayKey] || null;
  const todayRounds = todayRecord?.rounds || [];
  const nextRoundNumber = todayRounds.length + 1;
  const isCompletedToday = Boolean(todayRecord?.completed);

  const domainCategories = useMemo(
    () => getCategoriesForDailyDomain(activeDomain),
    [activeDomain]
  );
  const domainPillars = useMemo(
    () => getPillarsForDailyDomain(activeDomain),
    [activeDomain]
  );

  const selectedSet = useMemo(
    () => new Set(domainState.selectedTopicIds),
    [domainState.selectedTopicIds]
  );

  const selectedPool = useMemo(() => {
    const combined: GREQuestion[] = [];
    for (const id of domainState.selectedTopicIds) {
      const list = poolByTopic[id];
      if (list) combined.push(...list);
    }
    return combined;
  }, [domainState.selectedTopicIds, poolByTopic]);

  const poolFreshness = useMemo(
    () => computeDailyPoolFreshness(selectedPool, domainState),
    [selectedPool, domainState]
  );

  const selectedPoolCount = poolFreshness.totalUnique;

  const scopeSummary = useMemo(
    () => summarizeDailyScopeLabel(activeDomain, domainState.selectedTopicIds),
    [activeDomain, domainState.selectedTopicIds]
  );

  const streakStats = useMemo(
    () => computeDailyStreakStats(domainState.days, todayKey),
    [domainState.days, todayKey]
  );

  const heatmap = useMemo(
    () => buildHeatmapCalendar(domainState.days, todayKey, 52),
    [domainState.days, todayKey]
  );

  const [inspectedDateKey, setInspectedDateKey] = useState<string>(todayKey);

  const inspectedCell: HeatmapCell | null = useMemo(() => {
    for (const col of heatmap.weeks) {
      for (const cell of col) {
        if (cell.dateKey === inspectedDateKey) return cell;
      }
    }
    return null;
  }, [heatmap, inspectedDateKey]);

  const attemptsById = useMemo(() => {
    const map: Record<string, TestAttempt> = {};
    for (const att of attempts) {
      map[att.id] = att;
    }
    return map;
  }, [attempts]);

  const toggleSingleTopic = (topicId: string) => {
    const next = selectedSet.has(topicId)
      ? domainState.selectedTopicIds.filter((id) => id !== topicId)
      : [...domainState.selectedTopicIds, topicId];
    onUpdateSelectedTopics(activeDomain, next);
  };

  const selectOnlyTopic = (topicId: string) => {
    onUpdateSelectedTopics(activeDomain, [topicId]);
  };

  const togglePillar = (pillar: string) => {
    const pillarIds = domainCategories.filter((c) => c.pillar === pillar).map((c) => c.id);
    const allSelected = pillarIds.every((id) => selectedSet.has(id));
    if (allSelected) {
      const removeSet = new Set(pillarIds);
      onUpdateSelectedTopics(
        activeDomain,
        domainState.selectedTopicIds.filter((id) => !removeSet.has(id))
      );
    } else {
      const merged = Array.from(new Set([...domainState.selectedTopicIds, ...pillarIds]));
      onUpdateSelectedTopics(activeDomain, merged);
    }
  };

  const selectOnlyPillar = (pillar: string) => {
    const pillarIds = domainCategories.filter((c) => c.pillar === pillar).map((c) => c.id);
    onUpdateSelectedTopics(activeDomain, pillarIds);
  };

  const selectAllDomain = () => {
    onUpdateSelectedTopics(
      activeDomain,
      domainCategories.map((c) => c.id)
    );
  };

  const clearDomainSelection = () => {
    onUpdateSelectedTopics(activeDomain, []);
  };

  const domainLabel = activeDomain === 'quant' ? 'Quant' : 'Verbal';
  const batchCount = Math.min(DAILY_BATCH_SIZE, selectedPoolCount);
  const canStart = selectedPoolCount > 0;

  return (
    <main className="flex-1 max-w-7xl w-full mx-auto px-4 lg:px-8 py-8 space-y-6">
      {/* Header + Separate Quant / Verbal Switcher */}
      <section className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div className="space-y-1.5">
          <div className="text-xs font-semibold text-[#1E3A5F] dark:text-blue-400">
            Daily Mastery Loop · {DAILY_BATCH_SIZE} Random Questions · {DAILY_TARGET_ACCURACY}% Accuracy Goal
          </div>
          <h1 className="text-2xl lg:text-3xl font-bold text-slate-900 dark:text-white tracking-tight">
            {domainLabel} Daily Work
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 max-w-2xl">
            Pick any single chapter, full section, or entire {domainLabel} bank. Keep solving fresh{' '}
            {DAILY_BATCH_SIZE}-question random sets until you score at least{' '}
            <span className="font-semibold text-slate-900 dark:text-white">
              {DAILY_TARGET_ACCURACY}%
            </span>{' '}
            on a set to complete today’s practice.
          </p>
        </div>

        {/* Quant vs Verbal Independent Daily Work Switcher */}
        <div
          role="tablist"
          aria-label="Daily Work Section Switcher"
          className="inline-flex items-center p-1 bg-[#EAE7DF] dark:bg-[#161B22] border border-[#D8D5CC] dark:border-[#262D38] rounded-xl self-start md:self-auto shrink-0"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeDomain === 'quant'}
            onClick={() => {
              onChangeDomain('quant');
              setInspectedDateKey(todayKey);
            }}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
              activeDomain === 'quant'
                ? 'bg-[#1E3A5F] dark:bg-blue-600 text-white shadow-xs'
                : 'text-slate-700 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white'
            }`}
          >
            <span>Quant Daily Work</span>
            {quantTodayDone && (
              <CheckCircle2
                className={`w-3.5 h-3.5 ${
                  activeDomain === 'quant' ? 'text-emerald-300' : 'text-emerald-600 dark:text-emerald-400'
                }`}
                aria-label="Quant completed today"
              />
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeDomain === 'verbal'}
            onClick={() => {
              onChangeDomain('verbal');
              setInspectedDateKey(todayKey);
            }}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
              activeDomain === 'verbal'
                ? 'bg-[#1E3A5F] dark:bg-blue-600 text-white shadow-xs'
                : 'text-slate-700 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white'
            }`}
          >
            <span>Verbal Daily Work</span>
            {verbalTodayDone && (
              <CheckCircle2
                className={`w-3.5 h-3.5 ${
                  activeDomain === 'verbal' ? 'text-emerald-300' : 'text-emerald-600 dark:text-emerald-400'
                }`}
                aria-label="Verbal completed today"
              />
            )}
          </button>
        </div>
      </section>

      {/* Streak & Progress KPI Strip */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-[#161B22] border border-[#E4E2DC] dark:border-[#262D38] rounded-xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Current Streak</span>
            <Flame className="w-4 h-4 text-amber-600 dark:text-amber-400" />
          </div>
          <div className="mt-1.5 text-2xl font-bold font-mono-tabular text-slate-900 dark:text-white">
            {streakStats.currentStreak}{' '}
            <span className="text-xs font-normal text-slate-500 dark:text-slate-400">
              {streakStats.currentStreak === 1 ? 'day' : 'days'}
            </span>
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Consecutive {domainLabel} days ≥ {DAILY_TARGET_ACCURACY}%
          </div>
        </div>

        <div className="bg-white dark:bg-[#161B22] border border-[#E4E2DC] dark:border-[#262D38] rounded-xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Longest Streak</span>
            <Target className="w-4 h-4 text-[#1E3A5F] dark:text-blue-400" />
          </div>
          <div className="mt-1.5 text-2xl font-bold font-mono-tabular text-slate-900 dark:text-white">
            {streakStats.longestStreak}{' '}
            <span className="text-xs font-normal text-slate-500 dark:text-slate-400">
              {streakStats.longestStreak === 1 ? 'day' : 'days'}
            </span>
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Best {domainLabel} daily run
          </div>
        </div>

        <div className="bg-white dark:bg-[#161B22] border border-[#E4E2DC] dark:border-[#262D38] rounded-xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Active Days Passed</span>
            <Calendar className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
          </div>
          <div className="mt-1.5 text-2xl font-bold font-mono-tabular text-emerald-700 dark:text-emerald-400">
            {streakStats.passedDays}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-mono-tabular">
            {streakStats.totalRounds} total 20-Q sets completed
          </div>
        </div>

        <div className="bg-white dark:bg-[#161B22] border border-[#E4E2DC] dark:border-[#262D38] rounded-xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Today ({formatReadableDate(todayKey).split(',')[0]})</span>
            <CheckCircle2
              className={`w-4 h-4 ${
                isCompletedToday
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-slate-400 dark:text-slate-500'
              }`}
            />
          </div>
          <div
            className={`mt-1.5 text-2xl font-bold font-mono-tabular ${
              isCompletedToday
                ? 'text-emerald-700 dark:text-emerald-400'
                : todayRounds.length > 0
                ? 'text-amber-700 dark:text-amber-400'
                : 'text-slate-900 dark:text-white'
            }`}
          >
            {isCompletedToday
              ? 'Completed'
              : todayRounds.length > 0
              ? `Best ${todayRecord?.bestAccuracy ?? 0}%`
              : 'Not Started'}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-mono-tabular">
            {todayRounds.length === 0
              ? `Goal: ≥ ${DAILY_TARGET_ACCURACY}% on 20 random Qs`
              : `${todayRounds.length} ${todayRounds.length === 1 ? 'round' : 'rounds'} today`}
          </div>
        </div>
      </section>

      {/* LeetCode-Style 52-Week Activity Heatmap */}
      <section
        aria-label={`${domainLabel} Daily Activity Heatmap`}
        className="bg-white dark:bg-[#161B22] border border-[#E4E2DC] dark:border-[#262D38] rounded-xl p-5 lg:p-6 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              {domainLabel} Activity Heatmap (Past 52 Weeks)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Hover or click any square to inspect that day’s sets and highest accuracy.
            </p>
          </div>

          <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
            <span>None</span>
            <span className={`w-3 h-3 rounded-[2px] ${HEATMAP_LEVEL_CLASSES[0]}`} />
            <span className="ml-1">&lt;90%</span>
            <span className={`w-3 h-3 rounded-[2px] ${HEATMAP_LEVEL_CLASSES[1]}`} />
            <span className="ml-1">Passed</span>
            <span className={`w-3 h-3 rounded-[2px] ${HEATMAP_LEVEL_CLASSES[2]}`} />
            <span className={`w-3 h-3 rounded-[2px] ${HEATMAP_LEVEL_CLASSES[3]}`} />
            <span className={`w-3 h-3 rounded-[2px] ${HEATMAP_LEVEL_CLASSES[4]}`} />
            <span>100%</span>
          </div>
        </div>

        <div className="overflow-x-auto pb-1">
          <div className="inline-flex flex-col gap-2 min-w-max">
            {/* Month Labels Row */}
            <div className="flex items-center pl-8 relative h-4 text-[11px] text-slate-500 dark:text-slate-400 font-medium">
              {heatmap.monthLabels.map((m) => (
                <span
                  key={`${m.label}-${m.weekIndex}`}
                  style={{ left: `${32 + m.weekIndex * 19}px` }}
                  className="absolute top-0 whitespace-nowrap"
                >
                  {m.label}
                </span>
              ))}
            </div>

            {/* Day Labels + 52 Week Columns */}
            <div className="flex items-start gap-2">
              <div className="flex flex-col gap-1 w-6 text-[10px] text-slate-400 dark:text-slate-500 font-medium pt-0.5 select-none">
                <span className="h-[15px] leading-[15px]" />
                <span className="h-[15px] leading-[15px]">Mon</span>
                <span className="h-[15px] leading-[15px]" />
                <span className="h-[15px] leading-[15px]">Wed</span>
                <span className="h-[15px] leading-[15px]" />
                <span className="h-[15px] leading-[15px]">Fri</span>
                <span className="h-[15px] leading-[15px]" />
              </div>

              <div className="flex gap-1" data-testid="daily-heatmap-grid">
                {heatmap.weeks.map((week, wIdx) => (
                  <div key={wIdx} className="flex flex-col gap-1">
                    {week.map((cell) => {
                      const statusText = cell.isFuture
                        ? 'Upcoming'
                        : !cell.record || cell.record.rounds.length === 0
                        ? 'No practice'
                        : cell.record.completed
                        ? `Passed (${cell.record.bestAccuracy}% best, ${cell.record.rounds.length} sets)`
                        : `In progress (${cell.record.bestAccuracy}% best, ${cell.record.rounds.length} sets)`;

                      const isSelectedCell = inspectedDateKey === cell.dateKey;

                      return (
                        <button
                          key={cell.dateKey}
                          type="button"
                          disabled={cell.isFuture}
                          onMouseEnter={() => setInspectedDateKey(cell.dateKey)}
                          onFocus={() => setInspectedDateKey(cell.dateKey)}
                          onClick={() => setInspectedDateKey(cell.dateKey)}
                          aria-label={`${formatReadableDate(cell.dateKey)}: ${statusText}`}
                          title={`${formatReadableDate(cell.dateKey)} — ${statusText}`}
                          className={`w-[15px] h-[15px] rounded-[3px] transition-transform focus:outline-none ${
                            cell.isFuture
                              ? 'bg-transparent cursor-default'
                              : `${HEATMAP_LEVEL_CLASSES[cell.level]} hover:scale-110 cursor-pointer`
                          } ${
                            cell.isToday
                              ? 'ring-2 ring-[#1E3A5F] dark:ring-blue-400 ring-offset-1 ring-offset-white dark:ring-offset-[#161B22]'
                              : isSelectedCell && !cell.isFuture
                              ? 'ring-1 ring-slate-700 dark:ring-slate-200'
                              : ''
                          }`}
                        />
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Interactive Date Inspector Bar */}
        <div className="pt-3 border-t border-[#E4E2DC] dark:border-[#262D38] flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2 text-slate-700 dark:text-slate-300">
            <span className="font-semibold text-slate-900 dark:text-white">
              {inspectedCell ? formatReadableDate(inspectedCell.dateKey) : formatReadableDate(todayKey)}
            </span>
            <span aria-hidden="true" className="text-slate-400">
              ·
            </span>
            {inspectedCell?.record && inspectedCell.record.rounds.length > 0 ? (
              <>
                <span
                  className={`font-semibold ${
                    inspectedCell.record.completed
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-amber-700 dark:text-amber-400'
                  }`}
                >
                  {inspectedCell.record.completed
                    ? `Daily Goal Passed (≥ ${DAILY_TARGET_ACCURACY}%)`
                    : `In Progress (Below ${DAILY_TARGET_ACCURACY}%)`}
                </span>
                <span aria-hidden="true" className="text-slate-400">
                  ·
                </span>
                <span className="font-mono-tabular">
                  {inspectedCell.record.rounds.length}{' '}
                  {inspectedCell.record.rounds.length === 1 ? 'set' : 'sets'} · Best{' '}
                  {inspectedCell.record.bestAccuracy}%
                </span>
              </>
            ) : (
              <span className="text-slate-500 dark:text-slate-400">
                No {domainLabel} Daily Work logged on this day
              </span>
            )}
          </div>

          <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono-tabular">
            {streakStats.passedDays} passed · {streakStats.attemptedDays} active days
          </div>
        </div>
      </section>

      {/* Today's 90% Mastery Challenge Panel */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        {/* Left: Launch & Active Scope */}
        <div
          className={`lg:col-span-7 rounded-xl p-6 border flex flex-col justify-between gap-5 ${
            isCompletedToday
              ? 'bg-emerald-50/70 dark:bg-emerald-950/20 border-emerald-500/40'
              : 'bg-white dark:bg-[#161B22] border-[#E4E2DC] dark:border-[#262D38]'
          }`}
        >
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span
                className={`text-xs font-semibold ${
                  isCompletedToday
                    ? 'text-emerald-800 dark:text-emerald-300'
                    : 'text-[#1E3A5F] dark:text-blue-400'
                }`}
              >
                {isCompletedToday
                  ? `Today's ${domainLabel} Daily Work Complete`
                  : todayRounds.length > 0
                  ? `Round ${nextRoundNumber} Ready · Keep Going Until ≥ ${DAILY_TARGET_ACCURACY}%`
                  : `Today's ${domainLabel} Challenge · Round 1`}
              </span>
              <span className="text-xs font-mono-tabular text-slate-500 dark:text-slate-400">
                {poolFreshness.totalUnique > 0
                  ? poolFreshness.unseenUnique > 0
                    ? `Fresh unseen: ${poolFreshness.unseenUnique.toLocaleString()} / ${poolFreshness.totalUnique.toLocaleString()} unique Qs`
                    : `Full cycle done (${poolFreshness.totalUnique.toLocaleString()} Qs) · recycling oldest first`
                  : 'Pool: 0 Qs'}
              </span>
            </div>

            <h2 className="text-xl font-bold text-slate-900 dark:text-white tracking-tight">
              {scopeSummary}
            </h2>

            {isCompletedToday ? (
              <p className="text-sm text-emerald-900 dark:text-emerald-200 leading-relaxed">
                You reached <span className="font-mono-tabular font-bold">{todayRecord?.bestAccuracy}%</span>{' '}
                accuracy today and locked in your green square on the {domainLabel} heatmap. You can stop for today or practice an extra 20-question bonus set.
              </p>
            ) : todayRounds.length > 0 ? (
              <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
                Your highest score today is{' '}
                <span className="font-mono-tabular font-bold text-amber-700 dark:text-amber-400">
                  {todayRecord?.bestAccuracy ?? 0}%
                </span>
                . Launch Round {nextRoundNumber} to get {batchCount} fresh random questions from your selected topics — score at least{' '}
                <span className="font-mono-tabular font-semibold">{DAILY_TARGET_ACCURACY}%</span> to finish today’s goal.
              </p>
            ) : (
              <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                Each round draws {batchCount || DAILY_BATCH_SIZE} random unseen questions from your checked topics below. If you score below {DAILY_TARGET_ACCURACY}%, you’ll immediately get another random 20-question set until you hit ≥ {DAILY_TARGET_ACCURACY}%.
              </p>
            )}
          </div>

          <div className="pt-4 border-t border-[#E4E2DC] dark:border-[#262D38] flex flex-wrap items-center justify-between gap-3">
            {/* Mode Toggle */}
            <div className="inline-flex items-center p-1 bg-[#F3F1EC] dark:bg-[#0E1117] border border-[#D8D5CC] dark:border-[#2A3240] rounded-lg">
              <button
                type="button"
                onClick={() => setPracticeMode('untimed')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ${
                  practiceMode === 'untimed'
                    ? 'bg-white dark:bg-[#161B22] text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Play className="w-3.5 h-3.5" />
                Untimed
              </button>
              <button
                type="button"
                onClick={() => setPracticeMode('timed')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ${
                  practiceMode === 'timed'
                    ? 'bg-white dark:bg-[#161B22] text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Clock className="w-3.5 h-3.5" />
                Timed
              </button>
            </div>

            <button
              type="button"
              disabled={!canStart}
              onClick={() => onStartDailyRound(activeDomain, practiceMode)}
              className={`inline-flex items-center gap-2 px-5 py-2.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                !canStart
                  ? 'bg-slate-300 dark:bg-slate-800 text-slate-500 cursor-not-allowed'
                  : isCompletedToday
                  ? 'bg-emerald-700 hover:bg-emerald-600 text-white'
                  : 'bg-[#1E3A5F] hover:bg-[#162C49] dark:bg-blue-600 dark:hover:bg-blue-500 text-white'
              }`}
            >
              {!canStart ? (
                'Select at Least 1 Topic Below'
              ) : isCompletedToday ? (
                <>
                  Practice Bonus {batchCount} Random Qs (Round {nextRoundNumber})
                  <ArrowRight className="w-4 h-4" />
                </>
              ) : todayRounds.length > 0 ? (
                <>
                  Start Next {batchCount} Random Questions (Round {nextRoundNumber})
                  <ArrowRight className="w-4 h-4" />
                </>
              ) : (
                <>
                  Start {batchCount} Random Questions (Round 1)
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </button>
          </div>
        </div>

        {/* Right: Today's Round-by-Round Log */}
        <div className="lg:col-span-5 bg-white dark:bg-[#161B22] border border-[#E4E2DC] dark:border-[#262D38] rounded-xl p-6 flex flex-col justify-between gap-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Today’s {domainLabel} Rounds ({todayRounds.length})
              </h3>
              <span className="text-[11px] font-mono-tabular text-slate-500 dark:text-slate-400">
                Target ≥ {DAILY_TARGET_ACCURACY}%
              </span>
            </div>

            {todayRounds.length === 0 ? (
              <div className="py-8 text-center border border-dashed border-[#D8D5CC] dark:border-[#2A3240] rounded-lg px-4 space-y-1.5">
                <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  No rounds completed today yet
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Start Round 1 to draw {DAILY_BATCH_SIZE} random questions from your selected topics.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-[#E4E2DC] dark:divide-[#262D38] max-h-56 overflow-y-auto pr-1">
                {todayRounds.map((round) => {
                  const linkedAttempt = attemptsById[round.attemptId];
                  return (
                    <div
                      key={`${round.attemptId}-${round.roundNumber}`}
                      className="py-2.5 flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-white">
                          <span>Round {round.roundNumber}</span>
                          <span aria-hidden="true" className="text-slate-400">
                            ·
                          </span>
                          <span
                            className={`font-mono-tabular ${
                              round.passed
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-amber-700 dark:text-amber-400'
                            }`}
                          >
                            {round.accuracyPercent}% ({round.correctCount}/{round.totalQuestions})
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                          {round.passed ? 'Passed ≥ 90%' : 'Below 90% — continue next set'} ·{' '}
                          {round.mode === 'timed' ? 'Timed' : 'Untimed'}
                        </div>
                      </div>

                      {linkedAttempt && (
                        <button
                          type="button"
                          onClick={() => onInspectAttempt(linkedAttempt)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold bg-[#F3F1EC] dark:bg-[#0E1117] hover:bg-[#E7E4DC] dark:hover:bg-slate-800 text-[#1E3A5F] dark:text-blue-400 shrink-0 transition-colors"
                        >
                          <RotateCcw className="w-3 h-3" />
                          Review
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400 pt-3 border-t border-[#E4E2DC] dark:border-[#262D38]">
            <span>
              {poolFreshness.totalUnique === 0
                ? 'Select topics below to build your non-repeating random question pool.'
                : poolFreshness.unseenUnique > 0
                ? `${poolFreshness.unseenUnique.toLocaleString()} of ${poolFreshness.totalUnique.toLocaleString()} unique questions are still brand-new — no repeats across rounds or days until every question is done.`
                : `All ${poolFreshness.totalUnique.toLocaleString()} unique questions in this scope have been practiced — next rounds recycle least-recent questions first.`}
            </span>
            {poolFreshness.practicedUnique > 0 && (
              <button
                type="button"
                onClick={() => onResetSeenHistory(activeDomain)}
                className="text-[11px] font-semibold text-[#1E3A5F] dark:text-blue-400 hover:underline shrink-0"
              >
                Reset seen pool
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Flexible Hierarchical Scope Picker (Single Chapter, Full Pillar, or Entire Domain) */}
      <section className="bg-white dark:bg-[#161B22] border border-[#E4E2DC] dark:border-[#262D38] rounded-xl p-5 lg:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[#E4E2DC] dark:border-[#262D38]">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              Select {domainLabel} Topics for Daily Work
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 font-mono-tabular">
              {domainState.selectedTopicIds.length} of {domainCategories.length} chapters selected ·{' '}
              {selectedPoolCount.toLocaleString()} questions in random pool
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={selectAllDomain}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#1E3A5F] hover:bg-[#162C49] dark:bg-blue-600 dark:hover:bg-blue-500 text-white transition-colors whitespace-nowrap"
            >
              Select All {domainLabel} ({domainCategories.length})
            </button>
            <button
              type="button"
              onClick={clearDomainSelection}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#F3F1EC] dark:bg-[#0E1117] hover:bg-[#E7E4DC] dark:hover:bg-slate-800 border border-[#D8D5CC] dark:border-[#2A3240] text-slate-700 dark:text-slate-300 transition-colors whitespace-nowrap"
            >
              Clear
            </button>
          </div>
        </div>

        {/* Pillar Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {domainPillars.map((pillar) => {
            const pillarCats = domainCategories.filter((c) => c.pillar === pillar);
            const selectedInPillar = pillarCats.filter((c) => selectedSet.has(c.id)).length;
            const allPillarSelected =
              pillarCats.length > 0 && selectedInPillar === pillarCats.length;
            const somePillarSelected =
              selectedInPillar > 0 && selectedInPillar < pillarCats.length;
            const pillarQuestionCount = pillarCats.reduce(
              (sum, c) => sum + (poolByTopic[c.id]?.length || 0),
              0
            );

            return (
              <div
                key={pillar}
                className="rounded-xl border border-[#E4E2DC] dark:border-[#262D38] bg-[#FAF9F6] dark:bg-[#0E1117]/60 overflow-hidden flex flex-col"
              >
                {/* Pillar Header with Full-Pillar Toggle & "Only This Pillar" Quick Button */}
                <div className="px-4 py-3 bg-[#F3F1EC] dark:bg-[#161B22] border-b border-[#E4E2DC] dark:border-[#262D38] flex items-center justify-between gap-2">
                  <label className="flex items-center gap-2.5 cursor-pointer min-w-0">
                    <input
                      type="checkbox"
                      checked={allPillarSelected}
                      ref={(el) => {
                        if (el) el.indeterminate = somePillarSelected;
                      }}
                      onChange={() => togglePillar(pillar)}
                      aria-label={`Select all ${pillar}`}
                      className="w-4 h-4 rounded border-slate-400 text-[#1E3A5F] focus:ring-[#1E3A5F] cursor-pointer shrink-0"
                    />
                    <span className="text-sm font-bold text-slate-900 dark:text-white truncate">
                      {pillar}
                    </span>
                  </label>

                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-[11px] font-mono-tabular text-slate-500 dark:text-slate-400">
                      {selectedInPillar}/{pillarCats.length} · {pillarQuestionCount} Qs
                    </span>
                    <button
                      type="button"
                      onClick={() => selectOnlyPillar(pillar)}
                      className="px-2 py-0.5 rounded text-[11px] font-semibold bg-white dark:bg-[#0E1117] border border-[#D8D5CC] dark:border-[#2A3240] text-[#1E3A5F] dark:text-blue-400 hover:bg-[#EAE7DF] dark:hover:bg-slate-800 transition-colors"
                      title={`Practice only full ${pillar}`}
                    >
                      Only
                    </button>
                  </div>
                </div>

                {/* Individual Chapter Rows */}
                <div className="divide-y divide-[#E4E2DC] dark:divide-[#262D38]">
                  {pillarCats.map((cat) => {
                    const checked = selectedSet.has(cat.id);
                    const qCount = poolByTopic[cat.id]?.length || 0;

                    return (
                      <div
                        key={cat.id}
                        className={`px-4 py-2.5 flex items-center justify-between gap-3 transition-colors ${
                          checked
                            ? 'bg-white dark:bg-[#161B22]'
                            : 'hover:bg-white/70 dark:hover:bg-[#161B22]/50'
                        }`}
                      >
                        <label className="flex items-center gap-2.5 cursor-pointer flex-1 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleSingleTopic(cat.id)}
                            className="w-4 h-4 rounded border-slate-400 text-[#1E3A5F] focus:ring-[#1E3A5F] cursor-pointer shrink-0"
                          />
                          <span
                            className={`text-xs truncate ${
                              checked
                                ? 'font-semibold text-slate-900 dark:text-white'
                                : 'text-slate-700 dark:text-slate-300'
                            }`}
                          >
                            {cat.name}
                          </span>
                          {checked && (
                            <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                          )}
                        </label>

                        <div className="flex items-center gap-2 shrink-0">
                          <span className="text-[11px] font-mono-tabular text-slate-500 dark:text-slate-400">
                            {qCount} Qs
                          </span>
                          <button
                            type="button"
                            onClick={() => selectOnlyTopic(cat.id)}
                            className="px-2 py-0.5 rounded text-[11px] font-medium text-slate-600 dark:text-slate-400 hover:text-[#1E3A5F] dark:hover:text-blue-400 hover:bg-[#F3F1EC] dark:hover:bg-slate-800 transition-colors"
                            aria-label={`Select only ${cat.name}`}
                          >
                            Only
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </main>
  );
};

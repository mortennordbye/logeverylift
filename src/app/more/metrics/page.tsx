import { MetricsClient } from "@/components/features/MetricsClient";
import {
  getExerciseProgress,
  getMetricsData,
  getMetricsCycles,
  getSummaryStats,
  getTopProgressingExercises,
  getCardioMetrics,
  getTriathlonMetrics,
  getHeatmapData,
  getMovementPatternBalance,
  getReadinessPerformance,
  getWeeklyMuscleVolume,
  getRecentPRs,
} from "@/lib/actions/metrics";
import { getWeightHistory } from "@/lib/actions/profile";
import { db } from "@/db";
import { exercises } from "@/db/schema/exercises";
import { users } from "@/db/schema/users";
import { loadArtThumbs } from "@/lib/exercise-art/load";
import { requireSession } from "@/lib/utils/session";
import { and, eq, inArray } from "drizzle-orm";

export default async function MetricsPage() {
  const session = await requireSession();
  const userId = session.user.id;

  // Every read starts at once. The progress chart waits only for the top
  // exercise, and the stills only for the lists that name exercises, not for
  // the slowest of the other reads.
  const metricsRead = getMetricsData().then((r) =>
    r.success ? r.data : { weekly: [], personalRecords: [], muscleBalance: [], moodDistribution: [] },
  );
  const prFeedRead = getRecentPRs(150);
  const topProgressRead = getTopProgressingExercises();
  const progressRead = metricsRead.then((m) => {
    const top = m.personalRecords[0] ?? null;
    return top ? getExerciseProgress(top.exerciseId) : null;
  });
  // Stills for every exercise the lists show. Built-ins only: a custom
  // exercise that shares a name is not the movement that was drawn.
  const builtInsRead = Promise.all([metricsRead, topProgressRead, prFeedRead]).then(([m, topProgressResult, prFeedResult]) => {
    const listedIds = [
      ...m.personalRecords.map((r) => r.exerciseId),
      ...(topProgressResult.success ? topProgressResult.data.map((r) => r.exerciseId) : []),
      ...(prFeedResult.success ? prFeedResult.data.map((r) => r.exerciseId) : []),
    ];
    return listedIds.length
      ? db
          .select({ id: exercises.id, name: exercises.name })
          .from(exercises)
          .where(and(inArray(exercises.id, [...new Set(listedIds)]), eq(exercises.isCustom, false)))
      : [];
  });

  const [
    metrics,
    prFeedResult,
    topProgressResult,
    progressResult,
    builtIns,
    summaryResult,
    weightHistoryResult,
    userRow,
    cyclesResult,
    cardioResult,
    triathlonResult,
    heatmapResult,
    movementResult,
    readinessResult,
    weeklyVolumeResult,
  ] = await Promise.all([
    metricsRead,
    prFeedRead,
    topProgressRead,
    progressRead,
    builtInsRead,
    getSummaryStats(),
    getWeightHistory(),
    db.query.users.findFirst({ where: eq(users.id, userId) }),
    getMetricsCycles(),
    getCardioMetrics(),
    getTriathlonMetrics(),
    getHeatmapData(),
    getMovementPatternBalance(),
    getReadinessPerformance(),
    getWeeklyMuscleVolume(),
  ]);
  const topExercise = metrics.personalRecords[0] ?? null;
  const artThumbs = await loadArtThumbs(builtIns);

  return (
    <MetricsClient
      weekly={metrics.weekly}
      personalRecords={metrics.personalRecords}
      muscleBalance={metrics.muscleBalance}
      moodDistribution={metrics.moodDistribution}
      summaryStats={summaryResult.success ? summaryResult.data : null}
      topProgressing={topProgressResult.success ? topProgressResult.data : []}
      initialProgress={progressResult?.success ? progressResult.data : []}
      initialExerciseId={topExercise?.exerciseId ?? null}
      weightHistory={weightHistoryResult.success ? weightHistoryResult.data : []}
      profileWeightKg={userRow?.weightKg ?? null}
      cycles={cyclesResult.success ? cyclesResult.data : []}
      cardioMetrics={cardioResult.success ? cardioResult.data : null}
      triathlonMetrics={triathlonResult.success ? triathlonResult.data : null}
      heatmapData={heatmapResult.success ? heatmapResult.data : []}
      movementPatternData={movementResult.success ? movementResult.data : []}
      readinessData={readinessResult.success ? readinessResult.data : []}
      weeklyMuscleVolume={weeklyVolumeResult.success ? weeklyVolumeResult.data : []}
      prFeed={prFeedResult.success ? prFeedResult.data : []}
      artThumbs={artThumbs}
    />
  );
}

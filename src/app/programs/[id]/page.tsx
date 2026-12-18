import { ProgramDetailClient } from "@/components/features/ProgramDetailClient";
import { getFriends } from "@/lib/actions/friends";
import { getProgramWithExercises } from "@/lib/actions/programs";
import { syncActiveCyclePeriodization } from "@/lib/actions/training-cycles";
import { getLastCompletedSession } from "@/lib/actions/workout-sessions";
import { programStepsView } from "@/lib/program-steps-view";
import { requireSession } from "@/lib/utils/session";
import { notFound } from "next/navigation";

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ editing?: string }>;
};

export default async function ProgramDetailPage({ params, searchParams }: Props) {
  const { id } = await params;
  const { editing } = await searchParams;
  const programId = Number(id);
  if (isNaN(programId)) notFound();

  const { user } = await requireSession();
  // Shows a periodized set's target, so this week's sync runs before the
  // program's sets are read (PZ-29). The other reads do not wait for it.
  const synced = syncActiveCyclePeriodization();
  const [programResult, lastSessionResult, friendsResult, steps] = await Promise.all([
    synced.then(() => getProgramWithExercises(programId)),
    getLastCompletedSession(programId),
    getFriends(),
    synced.then(() => programStepsView(user.id, programId)),
  ]);
  if (!programResult.success) notFound();

  const program = programResult.data;
  const exercises = program.programExercises.map((pe) => ({
    id: pe.id,
    name: pe.exercise.name,
    isTimed: pe.exercise.isTimed,
    isRunning: pe.exercise.name === "Running" || pe.exercise.discipline != null,
    discipline: pe.exercise.discipline,
    sets: pe.programSets,
    // Structured endurance steps in one line (docs/plans/one-program-model.md).
    stepSummary: steps?.summaries.get(pe.id) ?? null,
  }));

  return (
    <ProgramDetailClient
      programId={programId}
      programName={program.name}
      exercises={exercises}
      initialEditing={editing === "true"}
      lastSession={lastSessionResult.success ? lastSessionResult.data : null}
      friends={friendsResult.success ? friendsResult.data : []}
    />
  );
}

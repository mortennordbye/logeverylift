"use client";

import { ExercisesClient } from "@/components/features/ExercisesClient";
import { addExerciseToProgram } from "@/lib/actions/programs";
import { callAction } from "@/lib/utils/stale-bundle";
import type { Exercise } from "@/types/workout";
import { useBack } from "@/components/ui/BackLink";
import { markProgrammaticBack } from "@/lib/utils/nav-intent";
import { useRouter } from "next/navigation";

type Props = {
  programId: number;
  exercises: Exercise[];
  enduranceEnabled: boolean;
};

export function ProgramAddExerciseWrapper({ programId, exercises, enduranceEnabled }: Props) {
  const router = useRouter();
  const back = useBack({ href: `/programs/${programId}`, label: "Program" });

  async function handleSelect(exercise: Exercise) {
    const result = await callAction(addExerciseToProgram({ programId, exerciseId: exercise.id }));
    if (!result.success) return;
    // Back to the program in edit mode, in place of the picker: it slides back
    // and leaves no picker in history (a push of the program made Back loop).
    markProgrammaticBack();
    router.replace(`/programs/${programId}?editing=true`);
  }

  return (
    <div className="fixed inset-0 z-50 bg-background flex flex-col overflow-hidden">
      <ExercisesClient
        exercises={exercises}
        onSelectExercise={handleSelect}
        onBack={back.go}
        enduranceEnabled={enduranceEnabled}
      />
    </div>
  );
}

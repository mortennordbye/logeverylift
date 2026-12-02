/**
 * Workout Exercise Sets Page
 */

import { BikeExercise } from "@/components/features/bike/BikeExercise";
import { RideMode } from "@/components/features/bike/RideMode";
import { RideResults } from "@/components/features/bike/RideResults";
import { RideSummary } from "@/components/features/bike/RideSummary";
import { BrickRideDone } from "@/components/features/run/BrickRideDone";
import { RunExercise } from "@/components/features/run/RunExercise";
import { RunMode } from "@/components/features/run/RunMode";
import { RunResults } from "@/components/features/run/RunResults";
import { RunSummary } from "@/components/features/run/RunSummary";
import { WorkoutSetsClient } from "@/components/features/WorkoutSetsClient";
import { bikeExerciseView, handResultsView, rideAfterView, rideOfExercise } from "@/lib/bike-exercise-view";
import { enduranceEnabledFor } from "@/lib/endurance";
import { getProgramWithExercises } from "@/lib/actions/programs";
import { syncActiveCyclePeriodization } from "@/lib/actions/training-cycles";
import { getProgressiveSuggestions } from "@/lib/actions/workout-sets";
import { stepLabels } from "@/lib/program-steps-view";
import type { StepRow } from "@/lib/utils/program-steps";
import { offersSaveTheRide, resultSteps, rideSummary } from "@/lib/utils/ride-results";
import { pushPublicKey } from "@/lib/push";
import { brickRideView, brickRunOf } from "@/lib/run-brick";
import { runAfterView, runExerciseView } from "@/lib/run-exercise-view";
import { brickText, runResultRows, runSummary } from "@/lib/utils/run-results";
import { getUserSettings } from "@/lib/user-settings";
import { requireSession } from "@/lib/utils/session";
import { rideTestOf } from "@/lib/utils/workout-steps";
import { notFound } from "next/navigation";
import { SessionMatchBlock } from "@/components/features/SessionMatchBlock";
import { workoutSessionMatch } from "@/lib/session-match";
import { matchBlockView } from "@/lib/utils/session-match";
import type { Units } from "@/lib/utils/units";
import { WorkoutSessionStart } from "../../session-start";

/** The match block of the planned session a done ride or run counts for (docs/plans/session-check.md, decision 4); none without one. */
async function matchOf(userId: string, workoutSessionId: number, units: Units) {
  const found = await workoutSessionMatch(userId, workoutSessionId);
  if (!found) return null;
  return <SessionMatchBlock plannedSessionId={found.match.plannedSessionId} view={matchBlockView(found.match, found.garminOn, units)} />;
}

type Props = {
  params: Promise<{ id: string; programExerciseId: string }>;
  searchParams: Promise<{ hand?: string; ride?: string; results?: string; mode?: string; again?: string }>;
};

export default async function WorkoutExerciseSetsPage({ params, searchParams }: Props) {
  const [{ id, programExerciseId }, { hand, ride, results, mode, again }] = await Promise.all([params, searchParams]);
  const programId = Number(id);
  const peId = Number(programExerciseId);
  if (isNaN(programId) || isNaN(peId)) notFound();
  // Every screen keeps the workout going, except one that only shows a
  // finished ride or run: opening it must not start a new, empty workout.
  const live = (screen: React.ReactNode) => <><WorkoutSessionStart programId={programId} />{screen}</>;
  const done = (screen: React.ReactNode) => <><WorkoutSessionStart programId={programId} startNew={false} />{screen}</>;

  const { user } = await requireSession();
  // A PWA restored straight onto an exercise skips the workout page, so this
  // page runs the weekly sync before reading the sets too (PZ-29).
  await syncActiveCyclePeriodization();
  const [result, suggestionsResult, labels] = await Promise.all([
    getProgramWithExercises(programId),
    getProgressiveSuggestions(programId),
    stepLabels(user.id, peId),
  ]);
  if (!result.success) notFound();

  const program = result.data;
  const pe = program.programExercises.find((e) => e.id === peId);
  if (!pe) notFound();

  // A bike exercise of an endurance user is a ride (docs/plans/bike-ride-logger.md,
  // steps 2 to 4). Ride mode (?ride=1) runs the user's ride of this exercise;
  // with none, the bike screen shows. After a ride the screen is its summary,
  // and ?results=1 its results table. "Log by hand" (?hand=1) is the results
  // table with no ride.
  if (pe.exercise.discipline === "bike" && (await enduranceEnabledFor(user.id))) {
    const onlyExercise = program.programExercises.length === 1;
    const setNumbers = Object.fromEntries(pe.programSets.map((s) => [s.id, s.setNumber]));
    const sets = pe.programSets as (StepRow & { id: number })[];
    const doneHref = onlyExercise ? "/" : `/programs/${programId}/workout`;
    const [found, { units, timeZone }] = await Promise.all([ride === "1" ? rideOfExercise(user.id, peId) : null, getUserSettings(user.id)]);
    if (found) {
      return live(
        <RideMode
          key={found.view.ride.id}
          exerciseId={pe.exercise.id}
          initial={found.view}
          setNumbers={setNumbers}
          onlyExercise={onlyExercise}
          sessionCompleted={found.sessionCompleted}
          units={units}
          pushPublicKey={pushPublicKey()}
          workoutHref={`/programs/${programId}/workout`}
        />
      );
    }
    const bike = await bikeExerciseView(user.id, peId, pe.exercise.name, sets, rideTestOf(pe.rideTest) ?? null);
    if (bike && hand === "1" && !bike.liveRide) {
      const byHand = await handResultsView(user.id, programId, pe.exercise.name, sets, mode === "outdoor" || mode === "indoor" ? mode : bike.defaultMode);
      if (byHand) {
        return live(
          <RideResults
            programId={programId}
            exerciseId={pe.exercise.id}
            steps={resultSteps(byHand.plan, byHand.logs, units)}
            mode={byHand.plan.mode}
            setNumbers={setNumbers}
            sessionId={byHand.sessionId}
            sessionStart={byHand.sessionStart}
            hand
            garminWaiting={false}
            laterHref={doneHref}
            units={units}
          />
        );
      }
    }
    const after = bike?.doneRide ? await rideAfterView(user.id, peId) : null;
    // The ride of a brick hands over to its run; its results and summary wait until the run has started (docs/plans/run-logger.md, section 5 "Brick").
    const brickRun = after ? await brickRunOf(user.id, after.rideId) : null;
    if (after && brickRun && !brickRun.started) {
      return done(<BrickRideDone programId={programId} exerciseName={pe.exercise.name} doneLine={after.doneLine} endedEarly={after.status === "ended_early"} runHref={brickRun.href} />);
    }
    // Ride again (?again=1) after a finished ride: the bike screen, which starts a new workout, so the done one keeps its steps.
    const newRide = after !== null && again === "1" && after.status === "finished" && !offersSaveTheRide(after, onlyExercise);
    if (after && !newRide) {
      // Later and Done leave for home or the workout; a workout the ride could not finish yet goes back to the summary's Save the ride.
      const saveTheRide = offersSaveTheRide(after, onlyExercise);
      const leave = saveTheRide ? `/programs/${programId}/workout/exercises/${peId}` : doneHref;
      if (results === "1") {
        return done(
          <RideResults
            programId={programId}
            exerciseId={pe.exercise.id}
            steps={resultSteps(after.plan, after.logs, units)}
            mode={after.plan.mode}
            setNumbers={setNumbers}
            sessionId={after.sessionId}
            hand={false}
            garminWaiting={after.garminWaiting}
            laterHref={leave}
            units={units}
          />
        );
      }
      return done(
        <RideSummary
          programId={programId}
          exerciseName={pe.exercise.name}
          doneLine={after.doneLine}
          summary={rideSummary(after.plan, after.logs, units, after.garmin.stream)}
          rideId={after.rideId}
          garmin={{ state: after.garmin.state, candidates: after.garmin.candidates, mismatch: after.garmin.mismatch, options: after.garmin.options }}
          timeZone={timeZone}
          ftpTest={after.ftpTest}
          doneHref={doneHref}
          saveTheRide={saveTheRide}
          rideAgain={after.status === "ended_early" && !saveTheRide ? { sessionId: after.sessionId, sessionStart: after.sessionStart, programExerciseId: peId, mode: after.plan.mode } : null}
          rideAgainHref={after.status === "finished" && !saveTheRide ? `/programs/${programId}/workout/exercises/${peId}?again=1` : null}
          match={await matchOf(user.id, after.sessionId, units)}
        />
      );
    }
    if (bike) return live(<BikeExercise programId={programId} programExerciseId={peId} exerciseName={pe.exercise.name} data={bike} pushPublicKey={pushPublicKey()} />);
  }

  // A run exercise of an endurance user is a run (docs/plans/run-logger.md,
  // steps 2 to 4). Run mode (?ride=1) runs the user's run of this exercise;
  // with none, the run screen shows, with Resume while its run runs. After a
  // run the screen is its summary, and ?results=1 its results table. "Log by
  // hand" (?hand=1) keeps today's set list.
  if (pe.exercise.discipline === "run" && (await enduranceEnabledFor(user.id))) {
    const onlyExercise = program.programExercises.length === 1;
    const found = ride === "1" ? await rideOfExercise(user.id, peId, "run") : null;
    if (found) {
      return live(
        <RunMode
          key={found.view.ride.id}
          exerciseId={pe.exercise.id}
          initial={found.view}
          setNumbers={Object.fromEntries(pe.programSets.map((s) => [s.id, s.setNumber]))}
          onlyExercise={onlyExercise}
          sessionCompleted={found.sessionCompleted}
          workoutHref={`/programs/${programId}/workout`}
          brick={found.view.ride.brickRideId !== null}
        />
      );
    }
    const sets = pe.programSets as (StepRow & { id: number })[];
    const run = await runExerciseView(user.id, peId, pe.exercise.name, sets, pe.rideTest === "30min" ? "30min" : null);
    const after = run && !run.liveRun && hand !== "1" ? await runAfterView(user.id, peId) : null;
    // Run again (?again=1): the run page, to pick Treadmill or Outdoor. After a run that ended early the new run
    // goes in its workout, which opens again; after a finished run the page starts a new workout, so the done one keeps its steps.
    const againRun = after !== null && again === "1" && !offersSaveTheRide(after, onlyExercise);
    const runAgainOf = againRun && after.status === "ended_early" ? { id: after.sessionId, startTime: after.sessionStart } : null;
    if (after && !againRun) {
      const doneHref = onlyExercise ? "/" : `/programs/${programId}/workout`;
      // Later and Done leave for home or the workout; a workout the run could not finish yet goes back to the summary's Save the run.
      const saveTheRun = offersSaveTheRide(after, onlyExercise);
      const setNumbers = Object.fromEntries(pe.programSets.map((s) => [s.id, s.setNumber]));
      if (results === "1") {
        const { steps, rows } = runResultRows(after.plan, after.logs);
        return done(
          <RunResults
            programId={programId}
            exerciseId={pe.exercise.id}
            steps={steps}
            rows={rows}
            mode={after.plan.mode}
            setNumbers={setNumbers}
            sessionId={after.sessionId}
            garminWaiting={after.garminWaiting}
            laterHref={saveTheRun ? `/programs/${programId}/workout/exercises/${peId}` : doneHref}
          />
        );
      }
      const summary = runSummary(after.plan, after.logs, { beltEvents: after.beltEvents, stream: after.garmin.stream });
      const { timeZone, units } = await getUserSettings(user.id);
      return done(
        <RunSummary
          programId={programId}
          exerciseName={pe.exercise.name}
          doneLine={after.doneLine}
          summary={summary}
          rideId={after.rideId}
          garmin={{ state: after.garmin.state, candidates: after.garmin.candidates, mismatch: after.garmin.mismatch, options: after.garmin.options }}
          timeZone={timeZone}
          thresholdTest={after.thresholdTest}
          early={after.status === "ended_early" ? { kept: after.kept, endReason: after.endReason } : null}
          brickLine={after.brick ? brickText(after.brick, summary.numbers.seconds) : null}
          doneHref={doneHref}
          saveTheRun={saveTheRun}
          runAgainHref={saveTheRun ? null : `/programs/${programId}/workout/exercises/${peId}?again=1`}
          match={await matchOf(user.id, after.sessionId, units)}
        />
      );
    }
    if (run && !(hand === "1" && !run.liveRun)) {
      const brick = run.liveRun ? null : await brickRideView(user.id, programId);
      const screen = <RunExercise programId={programId} programExerciseId={peId} exerciseName={pe.exercise.name} data={run} pushPublicKey={pushPublicKey()} brick={brick} againSession={runAgainOf} />;
      // Run again after an early end starts its run in that workout, so this page starts no new one.
      return runAgainOf !== null ? done(screen) : live(screen);
    }
  }

  const suggestions = suggestionsResult.success ? suggestionsResult.data : {};

  return live(
    <WorkoutSetsClient
      programId={programId}
      programExerciseId={peId}
      exerciseName={pe.exercise.name}
      exerciseId={pe.exercise.id}
      sets={pe.programSets}
      isWorkout={true}
      exerciseCategory={pe.exercise.category ?? undefined}
      exerciseIsTimed={pe.exercise.isTimed}
      exerciseDiscipline={pe.exercise.discipline}
      suggestions={suggestions}
      overloadIncrementKg={pe.overloadIncrementKg != null ? Number(pe.overloadIncrementKg) : null}
      overloadIncrementReps={Number(pe.overloadIncrementReps ?? 0)}
      progressionAdvance={pe.progressionAdvance}
      progressionRequiredHits={pe.progressionRequiredHits}
      progressionScope={pe.progressionScope}
      progressionRegress={pe.progressionRegress}
      progressionBackoffPct={pe.progressionBackoffPct}
      progressionBackoffAfter={pe.progressionBackoffAfter}
      progressionReadiness={pe.progressionReadiness}
      progressionApplyToPlan={pe.progressionApplyToPlan}
      progressionSuppressEffortPrompt={pe.progressionSuppressEffortPrompt}
      exerciseTypeDefault={pe.exercise.exerciseType}
      notes={pe.notes}
      exerciseTypeOverride={pe.exerciseType}
      equipment={pe.exercise.equipment}
      weightStack={pe.weightStack}
      stepLabels={labels}
    />
  );
}

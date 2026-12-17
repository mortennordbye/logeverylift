/**
 * Poses from an illustration spec, and the spec's slug. Apart from schema.ts
 * so the renderer (scene.ts), which Progress and the exercise pages load, does
 * not bring zod with it.
 */

import type { ArtSpec } from "./schema";
import { BONE_LENGTH, HANDS, JOINTS, NEIGHBOURS, isHand, type Joint } from "./skeleton";

export type Point3 = [number, number, number];
export type Pose = Record<Joint, Point3>;

export function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

const sub = (a: Point3, b: Point3): Point3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len3 = (v: Point3) => Math.hypot(v[0], v[1], v[2]);

/** A joint placed well off where its bone can reach: a sign of a typo or the wrong joint. */
export type Miss = { frame: number; joint: Joint; parent: Joint; off: number; length: number };

const FEET: ReadonlySet<Joint> = new Set(["lAnkle", "rAnkle", "lToe", "rToe"]);

/**
 * Every keyframe as a complete pose, built outward from the anchor with each
 * bone at its exact length. A joint listed in the keyframe sets the bone's
 * direction from its (already placed) parent. A joint not listed keeps the
 * direction it had in the keyframe before, so moving an elbow carries the
 * wrist with it; except feet, which stay planted where they were unless
 * listed. Assumes keyframe 0 lists every joint (checkSpec).
 */
export function resolveFrames(spec: ArtSpec): { poses: Pose[]; misses: Miss[] } {
  const poses: Pose[] = [];
  const misses: Miss[] = [];
  spec.keyframes.forEach((frame, i) => {
    const prev = poses.at(-1);
    const anchor = frame[spec.anchor] ?? prev![spec.anchor];
    const out: Partial<Pose> = { [spec.anchor]: anchor };
    const queue: Joint[] = [spec.anchor];
    while (queue.length) {
      const parent = queue.shift()!;
      for (const child of NEIGHBOURS.get(parent) ?? []) {
        if (out[child]) continue;
        const length = BONE_LENGTH.get(`${parent}-${child}`)!;
        const listed = frame[child];
        const planted = !listed && FEET.has(child) ? prev![child] : null;
        // A hand left out of the first keyframe carries straight on from the forearm.
        const forearm = !prev && isHand(child) ? sub(out[parent]!, out[parent === "lWrist" ? "lElbow" : "rElbow"]!) : null;
        const dir = listed ? sub(listed, out[parent]!) : planted ? sub(planted, out[parent]!) : forearm ?? sub(prev![child], prev![parent]);
        const n = len3(dir) || 1;
        const placed: Point3 = [0, 1, 2].map((k) => out[parent]![k] + (dir[k] / n) * length) as Point3;
        // A hand is short enough that the wrist settling a few units would trip 15%.
        if (listed && len3(sub(listed, placed)) > (isHand(child) ? 6 : length * 0.15)) {
          misses.push({ frame: i, joint: child, parent, off: len3(sub(listed, placed)), length });
        }
        out[child] = placed;
        queue.push(child);
      }
    }
    poses.push(out as Pose);
  });
  return { poses, misses };
}

/** Whether the spec poses the hands (and so has them drawn and checked). */
export function hasHands(spec: ArtSpec): boolean {
  return HANDS.some((h) => spec.keyframes[0][h]);
}

/** The joints a spec draws: all of them, less the hands unless it poses them. */
export function drawnJoints(spec: ArtSpec): Joint[] {
  return hasHands(spec) ? [...JOINTS] : JOINTS.filter((j) => !isHand(j));
}

export function resolvePoses(spec: ArtSpec): Pose[] {
  return resolveFrames(spec).poses;
}

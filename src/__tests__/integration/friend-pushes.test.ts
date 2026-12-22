/**
 * A friend's reaction, a nudge and a friend request each send one push to the
 * person they are for (src/lib/friend-pushes.ts), and the action never waits
 * for it or fails with it.
 */
import { db } from "@/db";
import { friendships, programs, pushSubscriptions, users, workoutReactions } from "@/db/schema";
import { redeemFriendCode } from "@/lib/actions/friend-invites";
import { removeFriend, sendFriendRequest, sendNudge, toggleReaction } from "@/lib/actions/friends";
import { savePushSubscription, setNotificationPref } from "@/lib/actions/push";
import { env } from "@/lib/env";
import { sendFriendPush } from "@/lib/friend-pushes";
import { eq } from "drizzle-orm";
import * as webpush from "web-push";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSession, createUser } from "./factories";
import { asUser } from "./setup";

const { sendNotification } = vi.hoisted(() => ({ sendNotification: vi.fn() }));
vi.mock("web-push", async (importOriginal) => {
  const actual = await importOriginal<typeof import("web-push")>();
  return { ...actual, sendNotification: (...a: unknown[]) => sendNotification(...a) };
});

const KEYS = webpush.generateVAPIDKeys();
let me: string;
let kriss: string;
let devices = 0;

/** What was sent, as the device address and the payload. */
const pushes = () => sendNotification.mock.calls.map(([sub, body]) => ({ to: sub.endpoint as string, ...JSON.parse(body) }));
/** Every push so far has also stamped its device, so nothing runs on into the next test. */
async function sent(n: number) {
  await vi.waitFor(() => expect(sendNotification).toHaveBeenCalledTimes(n));
  await vi.waitFor(async () => {
    const rows = await db.select({ at: pushSubscriptions.lastUsedAt }).from(pushSubscriptions).where(eq(pushSubscriptions.userId, me));
    expect(rows.some((r) => r.at !== null)).toBe(true);
  });
}

beforeEach(async () => {
  sendNotification.mockReset().mockResolvedValue({ statusCode: 201 });
  Object.assign(env, { VAPID_PUBLIC_KEY: KEYS.publicKey, VAPID_PRIVATE_KEY: KEYS.privateKey, VAPID_SUBJECT: "mailto:test@example.com" });
  me = (await createUser({ name: "Me" })).id;
  kriss = (await createUser({ name: "Kriss" })).id;
  for (const id of [me, kriss]) {
    asUser(id);
    await savePushSubscription({ endpoint: `https://fcm.googleapis.com/fcm/send/${id}-${++devices}`, keys: { p256dh: "BNcR", auth: "tBHI" } });
  }
});

afterEach(() => {
  Object.assign(env, { VAPID_PUBLIC_KEY: undefined, VAPID_PRIVATE_KEY: undefined, VAPID_SUBJECT: undefined });
});

const befriend = () => db.insert(friendships).values({ requesterId: me, addresseeId: kriss, status: "accepted" });

async function myWorkout() {
  const [program] = await db.insert(programs).values({ userId: me, name: "Bike tempo" }).returning();
  return createSession(me, program.id, { isCompleted: true });
}

describe("a reaction", () => {
  it("tells the workout's owner who, what and which workout", async () => {
    await befriend();
    const workout = await myWorkout();
    asUser(kriss);
    expect((await toggleReaction({ sessionId: workout.id, emoji: "💪" })).success).toBe(true);
    await sent(1);
    expect(pushes()).toEqual([
      {
        to: expect.stringContaining(me),
        title: "Kriss reacted 💪",
        body: "Bike tempo",
        // One tag per workout: a second reaction takes the first one's place.
        tag: `reaction-${workout.id}`,
        url: "/more/friends",
      },
    ]);
  });

  it("sends nothing for a reaction taken away or put back", async () => {
    await befriend();
    const workout = await myWorkout();
    asUser(kriss);
    for (const emoji of ["💪", "💪", "💪", "🔥"]) await toggleReaction({ sessionId: workout.id, emoji });
    await sent(2);
    expect(pushes().map((p) => p.title).sort()).toEqual(["Kriss reacted 💪", "Kriss reacted 🔥"].sort());
  });

  it("is saved when the push fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    sendNotification.mockRejectedValue(new Error("down"));
    await befriend();
    const workout = await myWorkout();
    asUser(kriss);
    expect(await toggleReaction({ sessionId: workout.id, emoji: "👏" })).toEqual({ success: true, data: { reacted: true } });
    await vi.waitFor(() => expect(log).toHaveBeenCalled());
    expect(await db.select().from(workoutReactions).where(eq(workoutReactions.sessionId, workout.id))).toHaveLength(1);
    log.mockRestore();
  });

  it("sends nothing when the Friends switch is off", async () => {
    await befriend();
    const workout = await myWorkout();
    asUser(me);
    expect((await setNotificationPref({ kind: "friends", enabled: false })).success).toBe(true);
    asUser(kriss);
    await sendFriendPush(me, { kind: "reaction", fromId: kriss, emoji: "💪", sessionId: workout.id });
    expect(sendNotification).not.toHaveBeenCalled();
  });
});

describe("a nudge and a request", () => {
  it("a nudge names the friend", async () => {
    await befriend();
    asUser(kriss);
    expect((await sendNudge({ toUserId: me })).success).toBe(true);
    await sent(1);
    expect(pushes()[0]).toMatchObject({ to: expect.stringContaining(me), title: "Kriss nudged you", url: "/more/friends" });
  });

  it("a friend request does not carry the stranger's name, and a repeat sends nothing", async () => {
    asUser(kriss);
    expect((await sendFriendRequest({ addresseeId: me })).success).toBe(true);
    await sent(1);
    expect(pushes()[0]).toMatchObject({ to: expect.stringContaining(me), title: "New friend request" });
    expect(JSON.stringify(pushes()[0])).not.toContain("Kriss");

    const withdraw = async () => {
      const [row] = await db.select({ id: friendships.id }).from(friendships).where(eq(friendships.requesterId, kriss));
      expect((await removeFriend({ friendshipId: row.id })).success).toBe(true);
    };
    await withdraw();
    expect((await sendFriendRequest({ addresseeId: me })).success).toBe(true);
    await withdraw();
    await befriend();
    await sendNudge({ toUserId: me });
    await sent(2);
    expect(pushes().map((p) => p.title)).toEqual(["New friend request", "Kriss nudged you"]);
  });

  it("a request through the invite link tells the sharer", async () => {
    await db.update(users).set({ friendCode: "sharecode1" }).where(eq(users.id, me));
    asUser(kriss);
    expect(await redeemFriendCode({ code: "sharecode1" })).toEqual({ success: true, data: { connected: true } });
    await sent(1);
    expect(pushes()[0]).toMatchObject({ to: expect.stringContaining(me), title: "New friend request" });
  });
});

// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from "vitest";
import { HISTORY_TAG_SCRIPT, readEntryKey, readPrevEntries, readPrevEntry } from "@/lib/utils/nav-history";

/**
 * The pre-hydration script that tags each history entry with the URL it was
 * pushed from. It runs before Next's router, so every push and replace the
 * router makes goes through it.
 */

type Tagged = { __lelPrev?: string; __NA?: boolean; tree?: string };
const state = () => window.history.state as Tagged | null;

beforeAll(() => {
  window.history.replaceState(null, "", "/");
  new Function(HISTORY_TAG_SCRIPT)();
});

describe("history tag", () => {
  it("has no previous page on the first entry", () => {
    expect(readPrevEntry()).toBeNull();
  });

  it("tags a push with the URL it came from, keeping the router's own fields", () => {
    window.history.replaceState(null, "", "/more?x=1");
    window.history.pushState({ __NA: true, tree: "t" }, "", "/more/metrics");
    expect(state()).toMatchObject({ __NA: true, tree: "t", __lelPrev: "/more?x=1" });
    expect(readPrevEntry()).toBe("/more?x=1");
  });

  it("keeps the tag when the router replaces the entry", () => {
    // Next replaces the current entry on every commit, with a fresh state object.
    window.history.replaceState({ __NA: true, tree: "u" }, "", "/more/metrics?tab=records");
    expect(state()).toMatchObject({ __NA: true, tree: "u", __lelPrev: "/more?x=1" });
    expect(readPrevEntries()).toEqual(["/more?x=1"]);
  });

  it("tags a push with null data", () => {
    window.history.pushState(null, "", "/history");
    expect(readPrevEntry()).toBe("/more/metrics?tab=records");
  });

  it("keeps the entries before, newest first, up to ten", () => {
    // Pushed so far: /more?x=1 > /more/metrics?tab=records > /history.
    expect(readPrevEntries()).toEqual(["/more/metrics?tab=records", "/more?x=1"]);
    for (let i = 0; i < 12; i++) window.history.pushState(null, "", `/p/${i}`);
    expect(readPrevEntries()).toHaveLength(10);
    expect(readPrevEntries()[0]).toBe("/p/10");
  });

  it("leaves non-object data alone", () => {
    window.history.pushState("raw", "", "/history/2");
    expect(window.history.state).toBe("raw");
    expect(readPrevEntry()).toBeNull();
  });

  it("gives each pushed entry its own key and keeps it on replace", () => {
    window.history.pushState(null, "", "/programs");
    const list = readEntryKey();
    expect(list).toEqual(expect.any(String));
    window.history.replaceState({ __NA: true }, "", "/programs");
    expect(readEntryKey()).toBe(list);
    window.history.pushState(null, "", "/programs/1");
    expect(readEntryKey()).not.toBe(list);
  });

  it("keys an entry that had none when the router replaces it", () => {
    // The first entry of a full load has no state; the router's first write is a replace.
    History.prototype.replaceState.call(window.history, null, "", "/");
    expect(readEntryKey()).toBeNull();
    window.history.replaceState({ __NA: true }, "", "/");
    expect(readEntryKey()).toEqual(expect.any(String));
  });

  it("wraps only once when the script runs again", () => {
    const push = window.history.pushState;
    new Function(HISTORY_TAG_SCRIPT)();
    expect(window.history.pushState).toBe(push);
  });
});

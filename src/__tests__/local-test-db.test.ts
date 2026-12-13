import { describe, expect, it } from "vitest";
import { databaseNameForCheckout } from "../../scripts/lib/local-test-db";
import { assertTestDatabase } from "../../scripts/lib/test-database";

describe("databaseNameForCheckout", () => {
  it("keeps the plain name in the main checkout", () => {
    expect(databaseNameForCheckout("logeverylift_int_test", undefined)).toBe("logeverylift_int_test");
  });

  it("puts the worktree name before _test, so two checkouts never share a database", () => {
    expect(databaseNameForCheckout("logeverylift_int_test", "worktree-test-dbs")).toBe(
      "logeverylift_int_worktree_test_dbs_test",
    );
    expect(databaseNameForCheckout("logeverylift_test", "agent-a14b994e79a1ff5f5")).toBe(
      "logeverylift_agent_a14b994e79a1ff5f5_test",
    );
  });

  it("gives a name that the *_test guard accepts, whatever the folder is called", () => {
    const name = databaseNameForCheckout("logeverylift_int_test", "Fix/Æ Weird.Name--2");
    expect(() => assertTestDatabase(`postgresql://localhost/${name}`)).not.toThrow();
  });
});

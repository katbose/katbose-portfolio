import { describe, expect, test } from "bun:test";
import { AskRequestSchema } from "../../lib/companion/schemas";
import { VISITOR_ID, visitorIdSource } from "./fingerprint";

const ID = "8f14e45fceea167a5a36dedd4bea2543";

describe("visitorIdSource", () => {
  test("loads the library once and shares its id", async () => {
    let loads = 0;
    const source = visitorIdSource(async () => {
      loads++;
      return ID;
    });
    expect(await Promise.all([source(), source()])).toEqual([ID, ID]);
    expect(await source()).toBe(ID);
    expect(loads).toBe(1);
  });

  test("a blocked library or a malformed id means no id, never an error", async () => {
    expect(await visitorIdSource(() => Promise.reject(new Error("blocked")))()).toBeNull();
    expect(await visitorIdSource(async () => "not an id!")()).toBeNull();
  });

  test("a question stops waiting; a later one gets the id", async () => {
    let finish: (id: string) => void = () => {};
    const source = visitorIdSource(() => new Promise((resolve) => (finish = resolve)));
    expect(await source(5)).toBeNull();
    finish(ID);
    expect(await source(5)).toBe(ID);
  });
});

test("the client's id pattern matches the server's", () => {
  for (const candidate of [ID, "short", "a".repeat(64), "a".repeat(65), "has-dash-0123456789"]) {
    const server = AskRequestSchema.safeParse({ question: "q", visitorId: candidate }).success;
    expect(VISITOR_ID.test(candidate)).toBe(server);
  }
});

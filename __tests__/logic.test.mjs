import { describe, it, expect } from "vitest";
import {
  drawError,
  canManageExchange,
  canJoin,
  canLeave,
  myAssignment,
  statusLabel,
  fmtBudget,
  parseBudgetInput, searchableFields,
  canEditExclusions, exclusionsOf, pairKey, isExcludedPair, exclusionError,
  drawFailureMessage, drawMayReveal,
  wantsCalendarEntry, exchangeCalendarInputsChanged,
  isArchived, statusKey, canRevealExchange,
} from "../src/logic.js";

const adult = { id: "a1", name: "Alex", role: "adult" };
const child = { id: "c1", name: "Casey", role: "child" };

// The draw itself (Sattolo derangement) lives in the hub's secret_draw
// endpoint — computing it client-side would hand the organizer's browser the
// full pairing. See packages/hub __tests__/unit/secret-draw.test.ts.

describe("drawError", () => {
  it("rejects short and duplicate lists, accepts valid ones", () => {
    expect(drawError([])).toBeTruthy();
    expect(drawError(["m1"])).toBeTruthy();
    expect(drawError(["m1", "m1"])).toBeTruthy();
    expect(drawError(["m1", "m2"])).toBeNull();
  });
});

describe("gates", () => {
  const exchange = { id: "e1", status: "open" };
  const participants = [{ id: "p1", exchange_id: "e1", member_id: "c1" }];

  it("canManageExchange mirrors adult_writable", () => {
    expect(canManageExchange(adult)).toBe(true);
    expect(canManageExchange(child)).toBe(false);
    expect(canManageExchange(null)).toBe(false);
  });

  it("canJoin only while open and not already joined", () => {
    expect(canJoin(exchange, participants, adult)).toBe(true);
    expect(canJoin(exchange, participants, child)).toBe(false);
    expect(canJoin({ ...exchange, status: "drawn" }, participants, adult)).toBe(false);
    expect(canJoin(exchange, participants, null)).toBe(false);
  });

  it("canLeave only while open and joined", () => {
    expect(canLeave(exchange, participants, child)).toBe(true);
    expect(canLeave(exchange, participants, adult)).toBe(false);
    expect(canLeave({ ...exchange, status: "drawn" }, participants, child)).toBe(false);
  });
});

describe("myAssignment", () => {
  const exchange = { id: "e1", status: "drawn" };

  it("returns own row with a readable receiver", () => {
    const rows = [{ id: "a", exchange_id: "e1", giver_id: "c1", receiver_id: "m9" }];
    expect(myAssignment(exchange, rows, child)?.receiver_id).toBe("m9");
  });

  it("ignores other members' rows (visible post-reveal under sealed_until)", () => {
    const rows = [{ id: "a", exchange_id: "e1", giver_id: "c1", receiver_id: "m9" }];
    expect(myAssignment(exchange, rows, adult)).toBeNull();
  });
});

describe("formatting", () => {
  it("statusLabel falls back to raw status", () => {
    expect(statusLabel({ status: "open" })).toMatch(/Open/);
    expect(statusLabel({ status: "weird" })).toBe("weird");
  });

  it("fmtBudget renders whole and fractional dollars", () => {
    expect(fmtBudget(2500)).toBe("$25");
    expect(fmtBudget(2550)).toBe("$25.50");
    expect(fmtBudget(null)).toBeNull();
    expect(fmtBudget(0)).toBeNull();
  });

  it("parseBudgetInput round-trips dollars to cents", () => {
    expect(parseBudgetInput("25")).toBe(2500);
    expect(parseBudgetInput("$25.50")).toBe(2550);
    expect(parseBudgetInput("")).toBeNull();
    expect(parseBudgetInput("-5")).toBeNull();
    expect(parseBudgetInput("abc")).toBeNull();
  });
});

describe("don't-pair rules", () => {
  const rules = [
    { id: "x1", exchange_id: "e1", member_a_id: "a1", member_b_id: "c1" },
    { id: "x2", exchange_id: "e2", member_a_id: "a1", member_b_id: "z9" },
  ];

  it("are editable by adults while open or drawn, never after reveal", () => {
    expect(canEditExclusions({ status: "open" }, adult)).toBe(true);
    expect(canEditExclusions({ status: "drawn" }, adult)).toBe(true);
    expect(canEditExclusions({ status: "revealed" }, adult)).toBe(false);
    expect(canEditExclusions({ status: "open" }, child)).toBe(false);
    expect(canEditExclusions(null, adult)).toBe(false);
  });

  it("are scoped to the exchange and order-independent", () => {
    expect(exclusionsOf({ id: "e1" }, rules).map(r => r.id)).toEqual(["x1"]);
    expect(pairKey("b", "a")).toBe(pairKey("a", "b"));
    expect(isExcludedPair(rules, "c1", "a1")).toBe(true);
    expect(isExcludedPair(rules, "c1", "z9")).toBe(false);
  });

  it("refuse empty, identical, and duplicate pairs", () => {
    expect(exclusionError("", "a1", rules)).toMatch(/two people/);
    expect(exclusionError("a1", "a1", rules)).toMatch(/different/);
    expect(exclusionError("c1", "a1", rules)).toMatch(/already/);
    expect(exclusionError("c1", "z9", rules)).toBeNull();
  });
});

describe("drawFailureMessage", () => {
  const names = { a1: "Alex", c1: "Casey" };
  const nameOf = id => names[id];

  it("explains a rule set that would make the draw guessable", () => {
    const msg = drawFailureMessage({ reason: "constraints_too_revealing", over_constrained_member_ids: ["a1"] }, nameOf);
    expect(msg).toMatch(/Alex has only one person left/);
    expect(msg).toMatch(/wouldn't be secret/);
    // Unknown ids must not produce a dangling sentence.
    expect(drawFailureMessage({ reason: "constraints_too_revealing", over_constrained_member_ids: ["gone"] }, nameOf))
      .toMatch(/^Someone has only one person left/);
  });

  it("names who is stuck when the rules leave no draw", () => {
    const msg = drawFailureMessage({ reason: "constraints_unsatisfiable", over_constrained_member_ids: ["a1", "c1"] }, nameOf);
    expect(msg).toMatch(/Alex, Casey have nobody left/);
    expect(drawFailureMessage({ reason: "constraints_unsatisfiable", over_constrained_member_ids: [] }, nameOf))
      .toMatch(/no possible draw/);
  });

  it("maps every hub reason and falls back to the raw error", () => {
    for (const reason of ["not_enough_participants", "draw_closed", "draw_changed", "too_many_exclusions", "not_revealer"]) {
      expect(drawFailureMessage({ reason })).not.toBe("Draw failed.");
    }
    expect(drawFailureMessage({ error: "boom" })).toBe("boom");
    expect(drawFailureMessage({})).toBe("Draw failed.");
  });
});

describe("searchableFields", () => {
  it("matches on the details, not just the exchange title", () => {
    expect(searchableFields({ title: "Christmas", details: "£20 budget, cousins only" }))
      .toContain("£20 budget, cousins only");
  });
});

// ── The calendar half ─────────────────────────────────────────────────────────
// The shipped suggestion turns secret_santa.exchange_created into the calendar's
// create_event, whose event_date is REQUIRED — an empty one fails the automation
// run with `missing required param`, so the guard is the point of these tests.

describe("wantsCalendarEntry", () => {
  it("requires a full yyyy-mm-dd date", () => {
    expect(wantsCalendarEntry({ exchange_date: "2026-12-20" })).toBe(true);
    expect(wantsCalendarEntry({ exchange_date: "" })).toBe(false);
    expect(wantsCalendarEntry({ exchange_date: null })).toBe(false);
    expect(wantsCalendarEntry({})).toBe(false);
    expect(wantsCalendarEntry(null)).toBe(false);
    // A partial date is worse than none: it would reach the calendar as a day.
    expect(wantsCalendarEntry({ exchange_date: "2026-12" })).toBe(false);
  });
});

describe("exchangeCalendarInputsChanged", () => {
  const base = { id: "e1", title: "Christmas Exchange", exchange_date: "2026-12-20", budget_cents: 2500, details: "cousins only" };

  it("fires when the date moves or is cleared", () => {
    expect(exchangeCalendarInputsChanged(base, { ...base, exchange_date: "2026-12-21" })).toBe(true);
    expect(exchangeCalendarInputsChanged(base, { ...base, exchange_date: null })).toBe(true);
  });

  it("fires when the title changes — the entry's whole text", () => {
    expect(exchangeCalendarInputsChanged(base, { ...base, title: "Xmas Exchange" })).toBe(true);
  });

  it("stays quiet for an edit that cannot move the entry", () => {
    expect(exchangeCalendarInputsChanged(base, { ...base, budget_cents: 4000 })).toBe(false);
    expect(exchangeCalendarInputsChanged(base, { ...base, details: "bring wrapping paper" })).toBe(false);
    expect(exchangeCalendarInputsChanged(base, { ...base })).toBe(false);
  });

  it("treats a brand-new exchange as changed", () => {
    expect(exchangeCalendarInputsChanged(null, base)).toBe(true);
  });

  it("covers both transitions in and out of wanting an entry", () => {
    const dateless = { ...base, exchange_date: null };
    expect(exchangeCalendarInputsChanged(dateless, base) && wantsCalendarEntry(base)).toBe(true);
    expect(exchangeCalendarInputsChanged(base, dateless) && wantsCalendarEntry(base) && !wantsCalendarEntry(dateless)).toBe(true);
  });
});

// Archiving is the app's own archived_at column: the hub owns `status`, which
// is what releases the sealed assignments.
describe("archived exchanges", () => {
  const open = { id: "x", status: "open" };
  const archived = { ...open, archived_at: "2026-12-26T00:00:00.000Z" };

  it("archives by archived_at, whatever status it ended in", () => {
    expect(isArchived(open)).toBe(false);
    expect(isArchived(archived)).toBe(true);
    expect(statusKey(archived)).toBe("archived");
    expect(statusLabel(archived)).toBe("Archived");
    expect(statusLabel({ status: "revealed", archived_at: "t" })).toBe("Archived");
    expect(statusKey({ status: "drawn" })).toBe("drawn");
  });

  it("closes joining, leaving and the don't-pair rules once archived", () => {
    expect(canJoin(open, [], adult)).toBe(true);
    expect(canJoin(archived, [], adult)).toBe(false);
    expect(canLeave(archived, [{ exchange_id: "x", member_id: adult.id }], adult)).toBe(false);
    expect(canEditExclusions(archived, adult)).toBe(false);
  });
});

// Mirrors secret_draw.reveal_member_column: the hub refuses anyone else.
describe("canRevealExchange", () => {
  const drawn = { id: "x", status: "drawn", created_by: adult.id };

  it("lets only the adult who created a drawn exchange reveal it", () => {
    expect(canRevealExchange(drawn, adult)).toBe(true);
    expect(canRevealExchange(drawn, { ...adult, id: "a2" })).toBe(false);
    expect(canRevealExchange({ ...drawn, created_by: child.id }, child)).toBe(false);
    expect(canRevealExchange({ ...drawn, status: "open" }, adult)).toBe(false);
    expect(canRevealExchange({ ...drawn, status: "revealed" }, adult)).toBe(false);
    expect(canRevealExchange({ ...drawn, archived_at: "t" }, adult)).toBe(false);
    expect(canRevealExchange(drawn, null)).toBe(false);
  });

  it("lets any adult reveal once the creator has left or is no longer an adult, as the hub does", () => {
    const other = { ...adult, id: "a2" };
    expect(canRevealExchange(drawn, other, false)).toBe(true);
    expect(canRevealExchange({ ...drawn, created_by: "gone" }, child, false)).toBe(false);
    expect(canRevealExchange({ ...drawn, status: "open" }, other, false)).toBe(false);
  });
});

describe("drawMayReveal", () => {
  const people = (n) => Array.from({ length: n }, (_, i) => `p${i}`);
  const rule = (a, b) => ({ member_a_id: `p${a}`, member_b_id: `p${b}` });
  const couples = (n) => Array.from({ length: n }, (_, i) => rule(2 * i, 2 * i + 1));

  it("warns when knowing one match is enough to work out every match", () => {
    expect(drawMayReveal(people(3), [])).toBe(true);
    expect(drawMayReveal(people(4), couples(1))).toBe(true);
    expect(drawMayReveal(people(4), couples(2))).toBe(true);
    // Five people, each barred from the next: two circles are left.
    expect(drawMayReveal(people(5), [0, 1, 2, 3, 4].map((i) => rule(i, (i + 1) % 5)))).toBe(true);
  });
  it("does not warn when several draws stay possible", () => {
    expect(drawMayReveal(people(4), [])).toBe(false);
    expect(drawMayReveal(people(5), couples(1))).toBe(false);
    expect(drawMayReveal(people(5), couples(2))).toBe(false);
    expect(drawMayReveal(people(6), couples(3))).toBe(false);
    expect(drawMayReveal(people(8), couples(4))).toBe(false);
  });
  it("ignores rules about people who are not in the draw, and duplicates", () => {
    expect(drawMayReveal([...people(4), "p0"], [{ member_a_id: "x", member_b_id: "p0" }])).toBe(false);
  });
  it("says nothing about two people, or a group with no possible draw", () => {
    expect(drawMayReveal(people(2), [])).toBe(false);
    expect(drawMayReveal(people(3), [rule(0, 1), rule(0, 2)])).toBe(false);
  });
  it("looks at every draw when no single circle is possible", () => {
    // Two trios that only give within themselves: two ways round each, so your
    // own match says nothing about the other trio.
    const across = [0, 1, 2].flatMap((a) => [3, 4, 5].map((b) => rule(a, b)));
    expect(drawMayReveal(people(6), across)).toBe(false);
  });
  it("stays fast for a large group, and warns when it cannot finish checking", () => {
    const start = performance.now();
    expect(drawMayReveal(people(100), couples(50))).toBe(false);
    // A complete split: no single circle exists, and proving it takes too long.
    const split = people(40).flatMap((_, a) => (a < 20 ? Array.from({ length: 20 }, (_x, b) => rule(a, 20 + b)) : []));
    expect(drawMayReveal(people(40), split)).toBe(true);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

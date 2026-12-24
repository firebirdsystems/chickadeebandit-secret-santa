// The draw's rules in src/logic.js at their edges: when a draw could give the
// matches away, who is in which exchange, and what a refusal says.
import { describe, it, expect, beforeEach } from "vitest";
import {
  drawMayReveal, drawError, drawFailureMessage, pairKey, isExcludedPair, exclusionsOf,
  canJoin, canLeave, myParticipant, myAssignment, statusLabel, statusKey,
  fmtBudget, parseBudgetInput, wantsCalendarEntry, exchangeCalendarInputsChanged,
  outcomeUnknown, storedDiffers, failureLine,
} from "../src/logic.js";

/** The rule in plain words, worked out by listing every order of `n` people:
 *  the hub draws one circle through everybody when it can, any valid draw when
 *  it cannot, and someone's match gives everything away when only one of those
 *  draws has it. */
function givesAway(n, barred) {
  const draws = [];
  const extend = (draw) => {
    if (draw.length === n) { draws.push(draw); return; }
    for (let to = 0; to < n; to++) {
      if (to !== draw.length && !draw.includes(to) && !barred(draw.length, to)) extend([...draw, to]);
    }
  };
  extend([]);
  const oneCircle = (draw) => {
    let at = 0, steps = 0;
    do { at = draw[at]; steps++; } while (at !== 0);
    return steps === n;
  };
  const circles = draws.filter(oneCircle);
  const possible = circles.length ? circles : draws;
  return possible.some((draw) => draw.some((to, from) => possible.filter((d) => d[from] === to).length === 1));
}

describe("whether a draw could give the matches away", () => {
  it.each([3, 4, 5])("is right for %i people under every possible set of rules", (n) => {
    const pairs = [];
    for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) pairs.push([a, b]);
    const wrong = [];
    for (let set = 0; set < 2 ** pairs.length; set++) {
      const rules = pairs.filter((_, i) => set & (1 << i));
      const barred = (a, b) => rules.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
      const got = drawMayReveal(Array.from({ length: n }, (_, i) => `p${i}`), rules.map(([a, b]) => ({ member_a_id: `p${a}`, member_b_id: `p${b}` })));
      if (got !== givesAway(n, barred)) wrong.push(rules);
    }
    expect(wrong).toEqual([]);
  });
  it("needs no rules to answer", () => {
    expect(drawMayReveal(["a", "b", "c"], null)).toBe(true);
    expect(drawMayReveal(["a", "b", "c", "d"], undefined)).toBe(false);
  });
});

describe("before a draw", () => {
  it("says which way a list cannot be drawn", () => {
    expect(drawError(["m1", "m1", "m2"])).toBe("Duplicate participants in the draw.");
    expect(drawError(["m1"])).toBe("At least 2 participants are needed to draw.");
  });
  it("never mistakes two people for another two whose ids run together the same", () => {
    expect(pairKey("a", "bc")).not.toBe(pairKey("ab", "c"));
    expect(isExcludedPair([{ member_a_id: "a", member_b_id: "bc" }], "ab", "c")).toBe(false);
  });
  it("has no rules for no exchange", () => {
    expect(exclusionsOf(null, [{ id: "r1", exchange_id: "x1" }])).toEqual([]);
  });
});

describe("who is in which exchange", () => {
  const me = { id: "a1" };
  let exchange, participants;
  beforeEach(() => {
    exchange = { id: "x1", status: "open" };
    participants = [{ id: "p1", exchange_id: "x2", member_id: "a1" }, { id: "p2", exchange_id: "x1", member_id: "a2" }];
  });
  it("keeps being in one exchange apart from being in another", () => {
    expect(canJoin(exchange, participants, me)).toBe(true);
    expect(canLeave(exchange, participants, me)).toBe(false);
    expect(myParticipant(exchange, participants, me)).toBe(null);
    const joined = [...participants, { id: "p3", exchange_id: "x1", member_id: "a1" }];
    expect(canJoin(exchange, joined, me)).toBe(false);
    expect(canLeave(exchange, joined, me)).toBe(true);
    expect(myParticipant(exchange, joined, me).id).toBe("p3");
  });
  it("finds this member's match in this exchange, not in last year's", () => {
    const rows = [{ exchange_id: "x2", giver_id: "a1", receiver_id: "old" }, { exchange_id: "x1", giver_id: "a2", receiver_id: "theirs" }, { exchange_id: "x1", giver_id: "a1", receiver_id: "new" }];
    expect(myAssignment(exchange, rows, me).receiver_id).toBe("new");
    expect(myAssignment(exchange, rows.slice(0, 2), me)).toBe(null);
  });
  it("is nothing for nobody, or for no exchange", () => {
    for (const [x, m] of [[null, me], [exchange, null]]) {
      expect(canLeave(x, participants, m)).toBe(false);
      expect(canJoin(x, participants, m)).toBe(false);
      expect(myParticipant(x, participants, m)).toBe(null);
      expect(myAssignment(x, [{ exchange_id: "x1", giver_id: "a1", receiver_id: "a2" }], m)).toBe(null);
    }
  });
  it("labels each state, and nothing for no exchange", () => {
    expect(statusLabel({ status: "drawn" })).toBe("Drawn");
    expect(statusLabel({ status: "revealed" })).toBe("Revealed");
    expect(statusKey(null)).toBe("");
  });
});

describe("why the hub refused a draw", () => {
  const names = { a1: "Alex", c1: "Casey" };
  const say = (reason, ids) => drawFailureMessage({ reason, over_constrained_member_ids: ids }, id => names[id]);
  it("says what each reason means", () => {
    expect(say("not_enough_participants")).toBe("At least 2 participants who are still household members are needed.");
    expect(say("draw_closed")).toBe("This exchange can no longer be drawn.");
    expect(say("draw_changed")).toBe("The exchange changed while the draw was running (someone else may have drawn, or the participants or rules changed). Refresh and try again.");
    expect(say("not_revealer")).toBe("Only the person who started this exchange can re-draw it.");
    expect(say("too_many_exclusions")).toBe("There are too many don't-pair rules for one exchange.");
    expect(drawFailureMessage(null)).toBe("Draw failed.");
  });
  it("names who has one person left, and stands on its own when no name is known", () => {
    const rest = ", so the draw wouldn't be secret — anyone could work it out from the rules. Remove a rule or invite more people.";
    expect(say("constraints_too_revealing", ["a1"])).toBe(`Alex has only one person left${rest}`);
    expect(say("constraints_too_revealing", ["a1", "c1"])).toBe(`Alex, Casey have only one person left${rest}`);
    expect(say("constraints_too_revealing")).toBe(`Someone has only one person left${rest}`);
    expect(say("constraints_unsatisfiable")).toBe("The don't-pair rules leave no possible draw. Remove a rule or invite more people.");
    expect(drawFailureMessage({ reason: "constraints_unsatisfiable", over_constrained_member_ids: ["a1"] }))
      .toBe("The don't-pair rules leave no possible draw. a1 has nobody left to draw. Remove a rule or invite more people.");
  });
});

describe("budgets", () => {
  it("reads what a member types, and nothing from what is not an amount", () => {
    expect(parseBudgetInput(" $30 ")).toBe(3000);
    expect(parseBudgetInput("19.99")).toBe(1999);
    for (const text of [null, undefined, "  ", "$", "0", "5$", "3$0"]) expect(parseBudgetInput(text), String(text)).toBe(null);
  });
  it("shows no budget for none", () => {
    for (const cents of [undefined, "", "abc", -100]) expect(fmtBudget(cents)).toBe(null);
  });
});

describe("the calendar's inputs", () => {
  it("is a whole day and nothing around it", () => {
    for (const exchange_date of ["x2026-12-24", "2026-12-24T18:00"]) expect(wantsCalendarEntry({ exchange_date })).toBe(false);
  });
  it("takes no date and an empty one as the same", () => {
    expect(exchangeCalendarInputsChanged({ title: "T", exchange_date: null }, { title: "T", exchange_date: "" })).toBe(false);
    expect(exchangeCalendarInputsChanged({ title: "T", exchange_date: "" }, { title: "T" })).toBe(false);
  });
});

describe("a write whose answer was lost", () => {
  const err = (status, code, message = "hub text") => Object.assign(new Error(message), { status, code });
  it("is read back after any duplicate answer, by its code or by its text", () => {
    expect(outcomeUnknown(err(409, "UNIQUE_CONSTRAINT"))).toBe(true);
    expect(outcomeUnknown(err(409, undefined, "UNIQUE constraint failed: x.id"))).toBe(true);
    expect(outcomeUnknown(err(409))).toBe(false);
    expect(outcomeUnknown(undefined)).toBe(true);
  });
  it("differs from the form when the row is missing something the form has", () => {
    expect(storedDiffers(null, { title: "T" })).toBe(true);
    expect(storedDiffers({}, { title: null })).toBe(false);
  });
  it("asks for another try when the row could not be read back, whatever the answer", () => {
    expect(failureLine(err(404), { action: "save the exchange", thing: "exchange", found: null })).toBe("Couldn’t save the exchange — try again.");
    expect(failureLine(err(404), { action: "save the exchange", thing: "exchange", found: true, guarded: true })).toBe("This exchange was changed by someone else — check it first.");
  });
});

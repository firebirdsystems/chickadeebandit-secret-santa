// What the page decides in src/logic.js: the statements it writes, what other
// apps are told, who may reveal, what a draw's confirmation says, and what a
// member's own assignment card shows.
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, it, expect, beforeEach } from "vitest";
import {
  INSERT_EXCHANGE_SQL, UPDATE_EXCHANGE_SQL, INSERT_PARTICIPANT_SQL, INSERT_EXCLUSION_SQL, INSERT_NOTE_SQL, myNote,
  calendarRefId, exchangeAnnouncement, exchangeRetraction, calendarStep,
  linkedExchangeId, creatorCanReveal, canRevealExchange, drawWarning, drawDescription, drawRefusal, assignmentCard,
} from "../src/logic.js";

describe("a link to an exchange", () => {
  it("names it, by the old parameter too", () => {
    expect(["?exchangeId=x1", "?exchange=x1", "?exchangeId=x1&exchange=x2", "?exchangeId=&exchange=x2", "", "?other=1"].map(linkedExchangeId))
      .toEqual(["x1", "x1", "x1", "x2", null, null]);
  });
});

/** An INSERT's columns paired with the values it stores, `?` bound in order. */
function inserted(sql, params) {
  const [, table, cols, vals] = /^INSERT INTO app_secret_santa__(\w+) \(([^)]*)\) VALUES \((.*)\)$/.exec(sql);
  const columns = cols.split(", "), values = vals.split(", ");
  expect(columns).toHaveLength(values.length);
  expect(values.filter(v => v === "?")).toHaveLength(params.length);
  let i = 0;
  return { table, row: Object.fromEntries(columns.map((c, n) => [c, values[n] === "?" ? params[i++] : values[n]])) };
}

describe("what the page writes", () => {
  it("creates an exchange without naming its status: only the hub's draw may write that", () => {
    expect(inserted(INSERT_EXCHANGE_SQL, ["x1", "Holiday", "At ours", 2500, "2026-12-24", "a1", "now"])).toEqual({
      table: "exchanges",
      row: { id: "x1", title: "Holiday", details: "At ours", budget_cents: 2500, exchange_date: "2026-12-24", created_by: "a1", created_at: "now" },
    });
  });
  it("edits only an exchange's own words, budget and date, never its status or creator", () => {
    expect(UPDATE_EXCHANGE_SQL).toBe("UPDATE app_secret_santa__exchanges SET title = ?, budget_cents = ?, exchange_date = ?, details = ? WHERE id = ?");
  });
  it("joins in full view of everyone", () => {
    expect(inserted(INSERT_PARTICIPANT_SQL, ["p1", "x1", "a1", "now"])).toEqual({
      table: "participants", row: { id: "p1", exchange_id: "x1", member_id: "a1", visibility: "'everyone'", created_at: "now" },
    });
  });
  it("stores a rule's two people and a note's words in their own columns", () => {
    expect(inserted(INSERT_EXCLUSION_SQL, ["r1", "x1", "a1", "a2", "a3", "now"])).toEqual({
      table: "exclusions", row: { id: "r1", exchange_id: "x1", member_a_id: "a1", member_b_id: "a2", created_by: "a3", created_at: "now" },
    });
    expect(inserted(INSERT_NOTE_SQL, ["n1", "x1", "a1", "A scarf", "then", "now"])).toEqual({
      table: "gift_notes", row: { id: "n1", exchange_id: "x1", member_id: "a1", body: "A scarf", created_at: "then", updated_at: "now" },
    });
  });
  it("finds this member's note on this exchange, and no one else's", () => {
    const notes = [{ id: "1", exchange_id: "x1", member_id: "a2" }, { id: "2", exchange_id: "x2", member_id: "a1" }, { id: "3", exchange_id: "x1", member_id: "a1" }];
    expect(myNote({ id: "x1" }, notes, { id: "a1" }).id).toBe("3");
    expect(myNote({ id: "x2" }, notes, { id: "a2" })).toBe(null);
    expect(myNote({ id: "x1" }, notes, null)).toBe(null);
  });
});

describe("what other apps are told", () => {
  let exchange;
  beforeEach(() => {
    exchange = {
      id: "x1", title: "Holiday", exchange_date: "2026-12-24", created_by: "a1",
      details: "Mum does not know", budget_cents: 2500, status: "drawn", receiver_id: "a2",
    };
  });

  it("announces the title and the date, and nothing else about the exchange", () => {
    expect(exchangeAnnouncement(exchange, "a9")).toEqual({
      source_ref_id: "secret-santa:x1", title: "Holiday", exchange_date: "2026-12-24", created_by: "a1",
    });
  });
  it("names whoever is announcing when the creator is not known", () => {
    expect(exchangeAnnouncement({ ...exchange, created_by: undefined }, "a9").created_by).toBe("a9");
    expect(exchangeAnnouncement({ ...exchange, created_by: null }, undefined).created_by).toBe("unknown");
  });
  it("takes the date back under the name it was announced with", () => {
    expect(exchangeRetraction(exchange, "archived")).toEqual({ source_ref_id: "secret-santa:x1", title: "Holiday", reason: "archived" });
    expect(exchangeRetraction(exchange, "archived").source_ref_id).toBe(exchangeAnnouncement(exchange).source_ref_id);
    expect(calendarRefId("x2")).not.toBe(calendarRefId("x1"));
  });

  it("announces a set, moved or renamed date, and retracts a cleared one", () => {
    const dated = { title: "Holiday", exchange_date: "2026-12-24" };
    const undated = { title: "Holiday", exchange_date: null };
    expect(calendarStep(undated, dated)).toBe("announce");
    expect(calendarStep(dated, { ...dated, exchange_date: "2026-12-25" })).toBe("announce");
    expect(calendarStep(dated, { ...dated, title: "Yule" })).toBe("announce");
    expect(calendarStep(dated, undated)).toBe("retract");
  });
  it("tells other apps nothing when the calendar has nothing to change", () => {
    const dated = { title: "Holiday", exchange_date: "2026-12-24" };
    const undated = { title: "Holiday", exchange_date: null };
    expect(calendarStep(dated, { ...dated })).toBe(null);
    // Renaming an exchange that never had a date: there is no entry to rename.
    expect(calendarStep(undated, { ...undated, title: "Yule" })).toBe(null);
    // The page did not hold the exchange, and it has no date now.
    expect(calendarStep(null, undated)).toBe(null);
    expect(calendarStep(null, dated)).toBe("announce");
  });
});

describe("who may reveal", () => {
  const creator = { id: "a1", role: "adult" }, other = { id: "a2", role: "adult" };
  const exchange = { id: "x1", status: "drawn", created_by: "a1" };

  it("is the creator alone while they are an adult of the household", () => {
    expect(creatorCanReveal(exchange, [other, creator])).toBe(true);
    expect(canRevealExchange(exchange, other, creatorCanReveal(exchange, [other, creator]))).toBe(false);
  });
  it("is any adult once the creator has left or is no longer one", () => {
    expect(creatorCanReveal(exchange, [other])).toBe(false);
    expect(creatorCanReveal(exchange, [other, { ...creator, role: "child" }])).toBe(false);
    expect(canRevealExchange(exchange, other, creatorCanReveal(exchange, [other]))).toBe(true);
  });
  it("stays the creator while the roster is not loaded, which proves nothing", () => {
    expect(creatorCanReveal(exchange, [])).toBe(true);
  });
});

describe("before a draw", () => {
  const people = (n) => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `Person ${i}` }));
  const ids = (n) => people(n).map(p => p.id);
  const rule = (a, b) => ({ member_a_id: `p${a}`, member_b_id: `p${b}` });

  it("warns that few people, or few people with rules, can work out the matches", () => {
    expect(drawWarning(ids(3), [], people(3))).toBe(" With so few people, they may be able to work out everyone’s match.");
    expect(drawWarning(ids(4), [rule(0, 1), rule(2, 3)], people(4)))
      .toBe(" With this group and its “don’t pair” rules, people may be able to work out everyone’s match.");
    expect(drawWarning(ids(5), [], people(5))).toBe("");
  });
  it("counts only people still in the household, as the hub's draw does", () => {
    // Five joined, two have left: three are drawn.
    expect(drawWarning(ids(5), [], people(3))).toBe(" With so few people, they may be able to work out everyone’s match.");
  });
  it("says what the draw, or a second one, does, then the warning", () => {
    expect(drawDescription(false, "")).toBe("Names are matched on the server and stored so that only each giver can see who they got — nobody else, including you.");
    expect(drawDescription(true, " Careful.")).toBe("Existing assignments will be discarded and everyone gets a new person. Careful.");
  });
});

describe("a draw the hub refused", () => {
  const members = [{ id: "a1", name: "Alex" }, { id: "a2", name: "Sam" }];
  it("is explained in the app's own words when the hub names the reason", () => {
    const e = drawRefusal({ reason: "constraints_unsatisfiable", over_constrained_member_ids: ["a2", "left"], code: "DRAW", error: "hub text" }, 409, members);
    expect(e).toBeInstanceOf(Error);
    expect(e.message).toBe("The don't-pair rules leave no possible draw. Sam has nobody left to draw. Remove a rule or invite more people.");
    expect({ forUser: e.forUser, status: e.status, code: e.code }).toEqual({ forUser: true, status: 409, code: "DRAW" });
  });
  it("never shows the hub's own text for a reason it does not name", () => {
    const e = drawRefusal({ error: "D1_ERROR: boom", code: 7 }, 500, members);
    expect(e.message).toBe("Draw failed.");
    expect({ forUser: e.forUser, status: e.status, code: e.code }).toEqual({ forUser: false, status: 500, code: undefined });
    expect(drawRefusal(null, 502, members)).toMatchObject({ forUser: false, status: 502, code: undefined });
  });
});

describe("a member's own assignment card", () => {
  const me = { id: "a1", name: "Alex" }, sam = { id: "a2", name: "Sam" };
  let exchange, participants, mine;
  beforeEach(() => {
    exchange = { id: "x1", status: "drawn" };
    participants = [
      { exchange_id: "x1", member_id: "a1", hint: "My own hint" },
      { exchange_id: "x2", member_id: "a2", hint: "From another exchange" },
      { exchange_id: "x1", member_id: "a2", hint: "Loves LEGO" },
    ];
    mine = { exchange_id: "x1", giver_id: "a1", receiver_id: "a2" };
  });

  it("shows who they give to, that person's hint for this exchange, and their wish list", () => {
    expect(assignmentCard(exchange, participants, mine, [me, sam], me)).toEqual({ receiver: sam, hint: "Loves LEGO", wishlistMember: "a2" });
    expect(assignmentCard({ ...exchange, status: "revealed" }, participants, mine, [me, sam], me).receiver).toBe(sam);
  });
  it("is not there before the draw or once archived", () => {
    expect(assignmentCard({ ...exchange, status: "open" }, participants, mine, [me, sam], me)).toBe(null);
    expect(assignmentCard({ ...exchange, archived_at: "2026-12-26" }, participants, mine, [me, sam], me)).toBe(null);
  });
  it("is not there for someone who is not in the exchange", () => {
    expect(assignmentCard(exchange, participants, mine, [me, sam], { id: "a3" })).toBe(null);
    expect(assignmentCard(exchange, participants, mine, [me, sam], null)).toBe(null);
  });
  it("says so when their own row did not load", () => {
    expect(assignmentCard(exchange, participants, null, [me, sam], me)).toEqual({ missing: true });
  });
  it("opens no wish list for someone who has left", () => {
    expect(assignmentCard(exchange, participants.slice(0, 1), mine, [me], me)).toEqual({ receiver: null, hint: undefined, wishlistMember: null });
  });
});

describe("the home screen", () => {
  it("leaves out an archived exchange, on the day and before it", () => {
    const { agenda, glance } = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
    const db = new DatabaseSync(":memory:");
    db.exec(`CREATE TABLE app_secret_santa__exchanges (id TEXT, title TEXT, details TEXT, exchange_date TEXT, created_at TEXT, archived_at TEXT);
      INSERT INTO app_secret_santa__exchanges VALUES ('live', 'Live', '', '2026-12-24', '2026-11-01', NULL), ('old', 'Old', '', '2026-12-24', '2026-11-01', '2026-12-01');`);
    const titles = ({ source }, today) => db.prepare(source.query).all({ ":today": today }).map(r => r.title);
    expect(titles(agenda, "2026-12-24")).toEqual(["Live"]);
    expect(titles(glance, "2026-12-20")).toEqual(["Live"]);
  });
});

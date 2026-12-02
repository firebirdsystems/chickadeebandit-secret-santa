import { isAdult } from "./shared.js";
export { isAdult };

export const STATUS_LABELS = {
  open:     "Open — joining",
  drawn:    "Drawn",
  revealed: "Revealed",
  archived: "Archived",
};

/**
 * Archiving is the app's own column, not a status: the hub owns `status` (the
 * secret_draw endpoints are its only writers), because the reveal is what
 * releases every pairing.
 */
export function isArchived(exchange) {
  return !!exchange?.archived_at;
}

/** The chip class / label key: archived wins over whatever status it ended in. */
export function statusKey(exchange) {
  return isArchived(exchange) ? "archived" : exchange?.status ?? "";
}

export function statusLabel(exchange) {
  const key = statusKey(exchange);
  return STATUS_LABELS[key] ?? key;
}

/** Mirrors the adult_writable policy on exchanges and the secret_draw write_acl. */
export function canManageExchange(member) {
  return isAdult(member);
}

/**
 * Only the exchange's creator reveals — mirrors secret_draw.reveal_member_column
 * ("created_by"), which the hub enforces; created_by is closed to app updates.
 * Once the creator has left the household, or is no longer an adult, any adult
 * may, as the hub allows — or the exchange could never be revealed.
 */
export function canRevealExchange(exchange, member, creatorCanReveal = true) {
  return isAdult(member) && !!exchange && exchange.status === "drawn" && !isArchived(exchange)
    && (exchange.created_by === member.id || !creatorCanReveal);
}

export function canJoin(exchange, participants, member) {
  if (!member || !exchange || exchange.status !== "open" || isArchived(exchange)) return false;
  return !participants.some(p => p.exchange_id === exchange.id && p.member_id === member.id);
}

export function canLeave(exchange, participants, member) {
  if (!member || !exchange || exchange.status !== "open" || isArchived(exchange)) return false;
  return participants.some(p => p.exchange_id === exchange.id && p.member_id === member.id);
}

export function myParticipant(exchange, participants, member) {
  if (!member || !exchange) return null;
  return participants.find(p => p.exchange_id === exchange.id && p.member_id === member.id) ?? null;
}

/**
 * The caller's own assignment row. Under sealed_until, pre-reveal reads return
 * ONLY the caller's row; post-reveal they return everyone's — filter by giver.
 * The pairing itself is computed by the hub's secret_draw endpoint; it never
 * exists in any client, this one included.
 */
export function myAssignment(exchange, assignments, member) {
  if (!member || !exchange) return null;
  return assignments.find(a =>
    a.exchange_id === exchange.id && a.giver_id === member.id
  ) ?? null;
}

/**
 * Client-side pre-check that a participant list is drawable (the server
 * independently enforces this). Returns an error string or null.
 * Two participants is a legal (mutual) exchange; three or more is recommended.
 */
export function drawError(participantIds) {
  const unique = new Set(participantIds);
  if (unique.size !== participantIds.length) return "Duplicate participants in the draw.";
  if (unique.size < 2) return "At least 2 participants are needed to draw.";
  return null;
}

// ── "Don't pair" rules ────────────────────────────────────────────────────────
// Rules live in the exclusions table (adult_writable) and are read by the hub's
// secret_draw as forbidden giver/receiver pairs in BOTH directions. They can be
// edited until the exchange is revealed — a re-draw honours the current rules.

export function canEditExclusions(exchange, member) {
  return isAdult(member) && !isArchived(exchange) && (exchange?.status === "open" || exchange?.status === "drawn");
}

export function exclusionsOf(exchange, exclusions) {
  if (!exchange) return [];
  return exclusions.filter(e => e.exchange_id === exchange.id);
}

/** Order-independent identity of a pair, so A–B and B–A are the same rule. */
export function pairKey(a, b) {
  return [String(a), String(b)].sort().join("|");
}

export function isExcludedPair(exclusions, a, b) {
  const key = pairKey(a, b);
  return exclusions.some(e => pairKey(e.member_a_id, e.member_b_id) === key);
}

/** Pre-check for adding a rule. Returns an error string or null. */
export function exclusionError(a, b, exclusions) {
  if (!a || !b) return "Pick two people.";
  if (a === b) return "Pick two different people.";
  if (isExcludedPair(exclusions, a, b)) return "Those two are already kept apart.";
  return null;
}

/** Draws to look through before deciding there are enough to keep a secret. */
const ENOUGH_DRAWS = 2000;
/** Steps before giving up on a tangle of rules. */
const MAX_DRAW_STEPS = 50000;

/**
 * Whether the group and its "don't pair" rules leave so few draws that someone
 * could work out everyone's match from their own. Both are visible to every
 * member, so this says nothing they could not work out, and it uses no match.
 *
 * The hub prefers one circle that takes in everybody, so those are the draws
 * counted; when no circle is possible, every valid draw is. True when some
 * person's match belongs to exactly one of them, or when the search gives up.
 * An estimate: with ENOUGH_DRAWS found it says no without looking at them all.
 */
export function drawMayReveal(participantIds, exclusions) {
  const ids = [...new Set(participantIds)];
  if (ids.length < 3) return false;
  const barred = new Set((exclusions ?? []).map(e => pairKey(e.member_a_id, e.member_b_id)));
  const allowed = ids.map((a, i) => ids.flatMap((b, j) => i !== j && !barred.has(pairKey(a, b)) ? [j] : []));
  const circles = listDraws(allowed, true);
  if (!circles) return true;
  const draws = circles.length ? circles : listDraws(allowed, false);
  if (!draws) return true;
  if (draws.length >= ENOUGH_DRAWS) return false;
  const seen = new Map();   // "giver>receiver" → how many draws include it
  for (const draw of draws) {
    draw.forEach((to, from) => seen.set(`${from}>${to}`, (seen.get(`${from}>${to}`) ?? 0) + 1));
  }
  return [...seen.values()].includes(1);
}

/** Possible draws as arrays (index gives to value), up to ENOUGH_DRAWS, or
 *  null when the search ran out of steps. `circle`: only one-circle draws. */
function listDraws(allowed, circle) {
  const n = allowed.length;
  const draws = [], draw = Array(n).fill(-1), taken = Array(n).fill(false);
  let steps = 0;
  const visit = (from, placed) => {
    if (++steps > MAX_DRAW_STEPS) return false;
    if (placed === n) { draws.push([...draw]); return draws.length < ENOUGH_DRAWS; }
    for (const to of allowed[from]) {
      // Person 0 receives last in a circle: sooner would close it early.
      if (taken[to] || (circle && to === 0 && placed < n - 1)) continue;
      draw[from] = to; taken[to] = true;
      const more = visit(circle ? to : from + 1, placed + 1);
      draw[from] = -1; taken[to] = false;
      if (!more) return false;
    }
    return true;
  };
  visit(0, 0);
  return steps > MAX_DRAW_STEPS ? null : draws;
}

/** Human-readable failure for a draw response the hub refused. */
export function drawFailureMessage(json, nameOf = id => id) {
  switch (json?.reason) {
    case "not_enough_participants":
      return "At least 2 participants who are still household members are needed.";
    case "draw_closed":
      return "This exchange can no longer be drawn.";
    case "draw_changed":
      return "The exchange changed while the draw was running (someone else may have drawn, or the participants or rules changed). Refresh and try again.";
    case "not_revealer":
      return "Only the person who started this exchange can re-draw it.";
    case "too_many_exclusions":
      return "There are too many don't-pair rules for one exchange.";
    case "constraints_too_revealing": {
      // The hub refuses a rule set that leaves someone exactly one possible
      // person: the rules are visible to everyone, so that pairing would
      // already be public before anyone opened their assignment.
      const pinned = (json.over_constrained_member_ids ?? []).map(nameOf).filter(Boolean);
      const who = pinned.length ? ` ${pinned.join(", ")} ${pinned.length === 1 ? "has" : "have"} only one person left` : "Someone has only one person left";
      return `${who.trim()}, so the draw wouldn't be secret — anyone could work it out from the rules. Remove a rule or invite more people.`;
    }
    case "constraints_unsatisfiable": {
      const stuck = (json.over_constrained_member_ids ?? []).map(nameOf).filter(Boolean);
      const who = stuck.length ? ` ${stuck.join(", ")} ${stuck.length === 1 ? "has" : "have"} nobody left to draw.` : "";
      return `The don't-pair rules leave no possible draw.${who} Remove a rule or invite more people.`;
    }
    default:
      return json?.error || "Draw failed.";
  }
}

export function fmtBudget(cents) {
  if (cents == null || cents === "") return null;
  const n = Number(cents);
  if (!Number.isFinite(n) || n <= 0) return null;
  const dollars = n / 100;
  return `$${Number.isInteger(dollars) ? dollars.toLocaleString() : dollars.toFixed(2)}`;
}

export function parseBudgetInput(text) {
  const t = String(text ?? "").trim().replace(/^\$/, "");
  if (!t) return null;
  const n = Number(t);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 100);
}

/**
 * Fields the in-app search matches against (see hub-sdk `searchMatch`).
 * An exchange is found again by its details — the year, the group,
 * the budget note — as much as by its title.
 */
export function searchableFields(item) {
  return [item.title, item.details];
}

// ── The calendar half ─────────────────────────────────────────────────────────
// The exchange DATE is the only thing about an exchange that other apps have any
// business knowing: a household that put "Christmas Exchange, Dec 20th" on the
// board would put it on the calendar too. Who drew whom never leaves this app —
// `assignments` is sealed_until + endpoint_writes_only and `gift_notes` is
// owner_only, and an event on the bus is readable by every member with the app,
// so a payload naming a pairing would defeat both policies outright. Only the
// exchange's title and date go out.

/**
 * Whether an exchange should have an entry on the calendar at all.
 *
 * The date is optional in this app — an exchange can exist for weeks as "we're
 * doing one, date TBD" — and the calendar's `create_event` requires a real
 * `event_date`. An empty string counts as MISSING there, so publishing the
 * calendar-bearing event for a dateless exchange fails the automation run with
 * `missing required param` rather than doing nothing quietly. Guard first.
 */
export function wantsCalendarEntry(exchange) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(exchange?.exchange_date ?? ""));
}

/**
 * Whether an edit touched anything the calendar entry is made OF. Announcing is
 * idempotent — the calendar upserts on `source_ref_id` — but each publish still
 * spends one automation run, and rules are rate limited per day. A budget or a
 * details tweak cannot move the entry, so it must not re-announce.
 *
 * `title` DOES belong here, unlike subscriptions' equivalent: the title is the
 * entry's whole text, there is no later cycle to carry a rename, and a renamed
 * exchange whose calendar entry still says the old thing is the bug people
 * report. `budget_cents` and `details` deliberately do not — and `details` is
 * free text that is never exported anyway.
 */
export function exchangeCalendarInputsChanged(prev, next) {
  if (!prev) return true;
  return ["exchange_date", "title"].some(k => String(prev[k] ?? "") !== String(next[k] ?? ""));
}

// ── Retry after a lost response (app-template guide) ─────────────────────────

/**
 * Whether a failed create's answer leaves its outcome unknown — no status, a
 * 400, or a 5xx other than 507 — so the page reads the row back by its pinned
 * id. A `UNIQUE_CONSTRAINT` answer is a 400 too: the usual retry of a create
 * that landed collides on its own pinned id. Only finding the row under that
 * id says it landed.
 */
export function outcomeUnknown(e) {
  if (e?.code === "UNIQUE_CONSTRAINT" || /UNIQUE constraint failed/i.test(String(e?.message ?? ""))) return true;
  const status = Number(e?.status) || 0;
  return status === 0 || status === 400 || (status >= 500 && status !== 507);
}

/**
 * Whether a stored row differs from what the form holds now, over the form's
 * own fields only, compared as text with a missing value as empty.
 */
export function storedDiffers(row, fields) {
  return Object.keys(fields).some((k) => String(row?.[k] ?? "") !== String(fields[k] ?? ""));
}

export const SAVED_AS_FIRST = "Saved as first entered — check it and update what changed.";

/**
 * The line a failed write shows ("Refused, gone, or failed" in the app-template
 * guide): "try again" only when retrying can work. `action` and `thing` are the
 * app's own words. `found` is the caller's re-read after a write that changed
 * nothing: false = the row is gone, true = it is still there, null = the
 * re-read failed. A row still there after a plain `WHERE id = ?` write means
 * the row policy refused it; only a `guarded` write (one with a state
 * condition) can have been "changed by someone else". Decided from the error's
 * `status` / `code`, never from the hub's or the browser's text.
 */
export function failureLine(e, { action, thing, found, guarded = false } = {}) {
  if (e?.forUser) return e.message;
  if (e?.code === "UNIQUE_CONSTRAINT" || /UNIQUE constraint failed/i.test(String(e?.message ?? ""))) return `That ${thing} already exists.`;
  if (e?.status === 403 || (found === true && !guarded)) return `You don’t have permission to ${action}.`;
  if (e?.status === 507) return "The household’s storage is full — free up space first.";
  if (e?.status === 429) return "Too many tries — wait a minute and try again.";
  if (found === null) return `Couldn’t ${action} — try again.`;
  if (found === false || (found === undefined && e?.status === 404)) return `This ${thing} has been removed.`;
  if (found === true || e?.status === 409) return `This ${thing} was changed by someone else — check it first.`;
  return `Couldn’t ${action} — try again.`;
}

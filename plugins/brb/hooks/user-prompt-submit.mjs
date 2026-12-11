#!/usr/bin/env node
// hooks/user-prompt-submit.mjs — brb's UserPromptSubmit hook. Runs under lib/hook-runner.mjs:
// exit 0 always; a fault is one errors.log line and a systemMessage, never a block for its own
// fault.
//
// What it does: the whole prompt is one of three words, or it is not.
//   `brb` (or `brb <note>`)  start the hold: write away.json, block the prompt (no turn) with the
//                            confirmation as the reason and the prompt text suppressed. While
//                            already away it is not blocked and changes nothing: the prompt
//                            proceeds; Jo sees lib/text.mjs alreadyAwayText (`brb: still away
//                            since <since> (<duration>); N held. Only `back` ends the hold; …`)
//                            as a systemMessage, and the agent gets the same line over the away
//                            instruction as additionalContext, so it returns to holding. (On OMP
//                            the adapter handles `brb` itself: it shows that line, no turn.)
//   `back`                   end the hold (lib/back.mjs endHold: archive the digest to
//                            archive/<ts>.md, write checklist.json, the returned digest, from
//                            its items, clear away.json) and let the prompt through (no block)
//                            with two outputs carrying the same text: additionalContext for the
//                            agent, lib/text.mjs backInstruction (`brb: Jo is back (away
//                            <duration>). Reply with the list below verbatim as your whole
//                            message …`) over `brb: hold cleared; digest archived to <path>.`
//                            and the numbered list, one line per item, so the agent's reply IS
//                            the list; and a systemMessage with the same, for the surfaces that
//                            render hook frames. Why both: the mobile app renders
//                            no hook frame, so a blocked prompt showed Jo nothing; an assistant
//                            message renders everywhere. The only way out. The band's Back
//                            button (mods/band) sends this same word as the user's own prompt
//                            (`$.prompt.submit({ text: "back", asUser: true })`), so a press
//                            arrives here as `back` and ends the hold the same way.
//   `pending`                print the digest as a block reason and change nothing. The record
//                            and the digest are read under the session lock, so a digest a
//                            writer is mid-way through (lines appended, count not yet written)
//                            is not shown; a lock held past 2 s is a throw, logged, and the word
//                            proceeds to the model.
//   the returned digest      while home with checklist.json present (lib/text.mjs digestWord):
//                            `3` / `brb item 3` → the agent is told to show item 3 in full and
//                            work it (lib/back.mjs showItem); `done 3` / `brb done 3` → item 3 is
//                            ticked and the agent told (tickItem; the last tick closes the
//                            list); `brb clear` → every item not done in full, then the file is
//                            removed (clearReturned; also a systemMessage). A block or item too long
//                            for the context is exported whole first (export/<ts>-<what>.md) and
//                            the text points at it; a failed export keeps the list and says so in
//                            a systemMessage. All pass through as
//                            additionalContext. With no checklist, `3` and `done 3` are ordinary
//                            prompts (null) and the `brb …` forms say lib/text.mjs NO_OPEN_TEXT
//                            and start no hold. While away none of these is special. The band
//                            sends the `brb …` forms ending ` @<at>#<hold>`, the open list's `at`
//                            and hold number; such a word, checked first and under the session
//                            lock, with its work done in the same lock, is blocked (no turn) with
//                            a systemMessage when a hold is on, that list is not the open one, a
//                            hold has started and ended since (a newer `hold`), or the check
//                            cannot get the lock (a stated rule; logged). A typed item word's
//                            home check and its work also share one lock.
//   anything else, away      the prompt proceeds with the away instruction as additionalContext
//                            (lib/text.mjs awayInstruction, rendered with this session's hold
//                            command: the absolute path of scripts/brb.mjs and the session id;
//                            its first line is `brb: still away since <since> (<duration>); N
//                            held`). Jo typing is an exchange, typically an answer to an
//                            `on fire:` line, not a return: the hold stays. It is a new human
//                            turn, though, so `backstopped` and `toolLessStops` in away.json are
//                            cleared (one write, newTurn below; a second `brb` while away does
//                            the same, `pending` does not): the Stop hook's once-per-turn
//                            backstop and its tool-less bound count from this prompt, not from
//                            the turns before it.
//   anything else, home      null: nothing printed.
// `pending` while home is null too, and `back` while home passes through with
// `brb: you were not away; nothing held` as additionalContext: the word reaches the model as
// an ordinary reply (an agent that asked "revert or go back?" gets its answer). A digest longer
// than 8000 characters is cut at a line and ends `… (N more lines; full digest: <path>)`
// (lib/text.mjs cappedReason); the archive path is on the first line either way.
//
// In a Band room (0.7.0): when the prompt is a Band envelope (lib/band.mjs bandPrompt: the header at
// byte 0, exactly one `<band-message>` element), the words above are read from the element's body,
// with `@owner/agent` mentions removed, and only when all of these hold: `from-type="human"`, the
// sender's `from-id` is in config.json `bandOwnerIds` (lib/state.mjs bandOwnerIds), no
// question-box answer mark, a usable message id and room id, and the word does not end in an
// @word (the band panel's tag: refused, never a hold). A word that acts (a `brb` while away included) is checked, under the
// session lock that guards its work, against the room pins (lib/state.mjs pinConflict): the
// active hold's and the open returned list's. A pin naming another room refuses it and nothing
// is written. A Band `brb` pins its hold to the envelope's room. A refused or unauthorised word,
// and every other Band message, takes the "anything else" path, with brb's Band rules appended
// while away and one line saying why when the word was refused (also a systemMessage when no owner
// is set or the envelope has no usable id or room; that last one is logged). No Band output
// blocks: a blocked prompt starts no turn, so the room message would stay unsettled. Each honoured
// word's text reaches the agent as context under lib/text.mjs bandReplyLine (reply with it in one
// `jam_reply_to_message`). Prompts that are not Band envelopes never see a pin: the session's own
// window, and the band panel's presses, act as in 0.6.1.
//
// Every hold start, typed or Band, first moves a digest.md that has no away.json (left by hand or
// by pruning) to archive/<ts>.md under the same lock, and names the path: in the block reason
// (typed) or the agent's context (Band), never in the room reply. A hold never adopts it.
//
// How it fails: stdin not JSON, a thrown error, or no answer in 4 s → the runner logs it to
// ${XDG_STATE_HOME:-~/.local/state}/brb/errors.log and the prompt proceeds. An away.json that
// does not parse reads as home. Reasons name the way out in backticks (`back`, `brb`). Every
// away.json write here (`brb`, `back`, the new-turn reset) and `pending`'s read run under the
// session lock (lib/state.mjs withAwayLock) after a re-read; a lock held past 2 s (a live
// holder; a dead holder's lock is taken over at once) is a throw, logged, and the prompt
// proceeds.
//
// handle() runs on a worker thread: it returns a plain object or null, never exits or writes to
// stdout itself.

import { logError, runHook, invokedDirectly } from "../lib/hook-runner.mjs";
import { clearReturned, endHold, showItem, tickItem } from "../lib/back.mjs";
import { bandPrompt } from "../lib/band.mjs";
import { archiveDigest, bandOwnerIds, digestPath, freshAway, nextHold, pinConflict, readAway, readChecklist, readDigest, renderDigest, withAwayLock, writeAway } from "../lib/state.mjs";
import {
  AWAY_NOTICE,
  BAND_AWAY_RULES,
  BAND_CONTEXT_CAP,
  BAND_NOT_OWNER_TEXT,
  NOT_AWAY_TEXT,
  NO_OPEN_TEXT,
  PENDING_BAND_TEXT,
  REASON_CAP,
  alreadyAwayText,
  awayInstruction,
  bandBadEnvelopeText,
  bandNoOwnerText,
  bandOtherRoomText,
  bandReplyLine,
  bandStartedText,
  bandTaggedText,
  cappedReason,
  digestWord,
  holdCommand,
  orphanArchivedText,
  stalePressText,
  surfaceWord,
} from "../lib/text.mjs";

const block = (reason) => ({ decision: "block", reason, hookSpecificOutput: { hookEventName: "UserPromptSubmit", suppressOriginalPrompt: true } });
const context = (text) => ({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: text } });

/** A human prompt while away is a new turn: clear the Stop hook's per-turn backstop flag and tool-less count, in one write. */
function newTurn(sessionId, away, env) {
  if (!away.backstopped && away.toolLessStops === 0) return;
  away.backstopped = false;
  away.toolLessStops = 0;
  writeAway(sessionId, away, env);
}

/** A prompt that works the returned digest while home: its output; undefined when it is not one (the prompt goes on as usual). `locked`: the caller holds the session lock. */
function workReturned(sessionId, pick, env, { locked = false } = {}) {
  if (!readChecklist(sessionId, env)) return pick.prefixed ? context(NO_OPEN_TEXT) : undefined;
  if (pick.verb === "show") {
    const r = showItem(sessionId, pick.n, env, { locked });
    if (r?.systemMessage) return { systemMessage: r.systemMessage, ...context(r.agentText) };
    return r ? context(r.agentText) : pick.prefixed ? context(NO_OPEN_TEXT) : undefined;
  }
  if (pick.verb === "done") {
    const r = tickItem(sessionId, pick.n, env, { locked });
    return r ? context(r.agentText) : pick.prefixed ? context(NO_OPEN_TEXT) : undefined;
  }
  const r = clearReturned(sessionId, env, { locked });
  return r ? { systemMessage: r.text, ...context(r.agentText) } : context(NO_OPEN_TEXT);
}

/** A band press, under the session lock: dropped unless home with the list it names (`at` and `hold`) open; else its work, done in the same lock. */
function pressUnderLock(sessionId, pick, input, env) {
  const away = Boolean(readAway(sessionId, env));
  const open = readChecklist(sessionId, env);
  if (away || open?.at !== pick.token || open?.hold !== pick.hold) {
    const why = stalePressText(String(input.prompt).trim().replace(/\s+@\S+$/, ""), away ? "away" : open?.at === pick.token && pick.hold !== null && pick.hold < open.hold ? "cycled" : "gone");
    return { ...block(why), systemMessage: why };
  }
  return workReturned(sessionId, pick, env, { locked: true }) ?? null;
}

/**
 * A Band envelope → `{ text, note, shout }`: `text` the words to dispatch as if typed (an owner's
 * word, authorised), else null (no word); `note` one context line saying why a word was refused;
 * `shout` true when that line also goes to Jo as a systemMessage (no owner set, or no usable id).
 */
function classifyBand(band, env) {
  const w = band.words;
  const pick = w === null ? null : digestWord(w);
  // A tagged word is a terminal non-command: never handed to surfaceWord, which would read
  // `brb clear @x` as `brb` with the note `clear @x` and start a hold. Tagged means any command
  // form (`brb`, `back`, `pending`, a `brb …` list word) followed by a trailing @word that
  // bandWords kept (it removes only `@owner/agent` mentions): `brb @x` and `brb lunch @x` too.
  // A bare `3 @x` or `done 3 @x` stays an ordinary message, as a bare `3` from anyone is.
  const untagged = w === null ? null : w.replace(/\s+@\S+$/, "");
  const tagged = Boolean(pick?.token) || (untagged !== w && Boolean(surfaceWord(untagged) || digestWord(untagged)?.prefixed));
  if (tagged) return { text: null, note: bandTaggedText(w), shout: false };
  const word = w === null ? null : surfaceWord(w);
  if (!pick && !word) return { text: null, note: null, shout: false };
  const loud = Boolean(word || pick.prefixed); // a bare `3` or `done 3` from someone else is just a message
  const owners = bandOwnerIds(env);
  if (!owners.length) return { text: null, note: loud ? bandNoOwnerText(band.fromId) : null, shout: loud };
  if (!band.fromId || !owners.includes(band.fromId)) return { text: null, note: loud ? BAND_NOT_OWNER_TEXT : null, shout: false };
  if (!band.id || !band.room) {
    const what = band.id ? "room id" : "message id";
    logError("brb", "UserPromptSubmit", `Band envelope with no usable ${band.id ? "room" : "id"}; word not acted on`, env);
    return { text: null, note: bandBadEnvelopeText(what), shout: true };
  }
  return { text: w, note: null, shout: false };
}

/**
 * A Band prompt not acted on as a word (unauthorised, refused, or not a word): while away the away
 * instruction, brb's Band rules and `note` (and the new-turn reset: the caller holds the session
 * lock); at home `note` alone, or nothing. `shout` sends `note` to Jo as a systemMessage too.
 */
function bandAside(sessionId, away, note, shout, env, at) {
  const loud = note && shout ? { systemMessage: note } : {};
  if (away) {
    newTurn(sessionId, away, env);
    return { ...loud, ...context([awayInstruction(away, holdCommand(sessionId), at), BAND_AWAY_RULES, ...(note ? [note] : [])].join("\n\n")) };
  }
  return note ? { ...loud, ...context(note) } : null;
}

/**
 * A Band word refused because a pin names another room: `note` alone at home; while away the away
 * instruction, brb's Band rules and `note`. It changes nothing: no new-turn reset, no write.
 */
function roomRefusal(sessionId, away, note, at) {
  return context(away ? [awayInstruction(away, holdCommand(sessionId), at), BAND_AWAY_RULES, note].join("\n\n") : note);
}

/** An honoured Band word's output with bandReplyLine over its context; anything else as is. */
function replied(b, out) {
  const ctx = out?.hookSpecificOutput?.additionalContext;
  if (!b || typeof ctx !== "string") return out;
  return { ...out, hookSpecificOutput: { ...out.hookSpecificOutput, additionalContext: `${bandReplyLine(b.id)}\n\n${ctx}` } };
}

/**
 * @param {object} input  the UserPromptSubmit payload; session_id and prompt are read
 * @returns {object|null}
 */
export function handle(input, { env = process.env, now = () => new Date().toISOString(), afterSnapshot = null } = {}) {
  const sessionId = typeof input?.session_id === "string" ? input.session_id : "";
  // OMP's adapter is not handed Band envelopes; under it every prompt is ordinary.
  const band = env.BRB_HARNESS === "omp" ? null : bandPrompt(input?.prompt);
  if (!band) return answer(sessionId, input?.prompt, null, input, env, now, afterSnapshot);
  const { text, note, shout } = classifyBand(band, env);
  const out = answer(sessionId, text, { id: band.id, room: band.room, note, shout }, input, env, now, afterSnapshot);
  // No Band output blocks: a blocked prompt starts no turn and the room message stays unsettled.
  if (out?.decision === "block") {
    const { decision, reason, hookSpecificOutput, ...rest } = out;
    return { ...rest, ...context(`${bandReplyLine(band.id ?? "(no usable id)")}\n\n${reason}`) };
  }
  return out;
}

/**
 * The prompt's answer. `text`: what the word parsers read (the prompt; for a Band prompt the
 * owner's words, or null). `b`: null for an ordinary prompt, else `{ id, room, note, shout }`.
 * `afterSnapshot`: a test seam, called after the item-word path's unlocked checklist read.
 */
function answer(sessionId, text, b, input, env, now, afterSnapshot) {
  // OMP's adapter reads `brb item N` and `brb clear` as `brb` with a note, so OMP keeps 0.5.0's words.
  const pick = env.BRB_HARNESS === "omp" || (b && text === null) ? null : digestWord(text);
  // A band press carries the `at` and hold number of the list it was made for. It runs only while
  // that list is the open one, no hold is on and no hold has begun since; otherwise it is dropped
  // here, before any away handling, so a press that raced a `brb` never reaches the agent as an
  // answer. Check and work share one lock, so no `brb`, `back` or tick lands between them.
  // Stated rule, not a fault-deny: a band press whose check cannot run (the lock is not had) is
  // dropped too, since only the band sends the tagged word and the person can type it instead.
  // A fault in the work itself, once the check has passed, still fails open through the runner.
  if (pick?.token) {
    let entered = false;
    try {
      return withAwayLock(sessionId, env, () => {
        entered = true;
        return pressUnderLock(sessionId, pick, input, env);
      });
    } catch (err) {
      if (entered) throw err;
      const word = String(input.prompt).trim().replace(/\s+@\S+$/, "");
      const why = stalePressText(word, "unchecked", err?.message ?? String(err));
      logError("brb", "UserPromptSubmit", `dropped a band press (${word}) it could not check: ${err?.message ?? String(err)}`, env);
      return { ...block(why), systemMessage: why };
    }
  }
  // A typed item word: the home check and the work share one lock, so a `brb` cannot start
  // between them and have the word tick or clear the list during the hold. With no list open
  // there is nothing to tick, so the lock (which creates the session directory) is skipped and a
  // prompt at home leaves no state behind.
  if (pick) {
    const listed = Boolean(readChecklist(sessionId, env));
    afterSnapshot?.();
    // The home check, the pin check and the work share one lock. A Band word always takes it, whatever
    // the snapshot above said: a `back` landing after the snapshot could open a list pinned elsewhere.
    // A typed word with no list skips it, so a prompt at home leaves no session directory behind.
    const work = () => {
      if (readAway(sessionId, env)) return undefined;
      const conflict = b ? pinConflict(null, readChecklist(sessionId, env), b.room) : null;
      if (conflict) return { refused: roomRefusal(sessionId, null, bandOtherRoomText(text, conflict), now()) };
      return workReturned(sessionId, pick, env, { locked: true });
    };
    const out = listed || b ? withAwayLock(sessionId, env, work) : readAway(sessionId, env) ? undefined : workReturned(sessionId, pick, env);
    if (out?.refused !== undefined) return out.refused;
    if (out !== undefined) return replied(b, out);
  }
  const word = text === null ? null : surfaceWord(text);
  if (word?.word === "pending") {
    if (!readAway(sessionId, env)) return null;
    const got = withAwayLock(sessionId, env, () => {
      const away = readAway(sessionId, env);
      const conflict = b && away ? pinConflict(away, readChecklist(sessionId, env), b.room) : null;
      if (conflict) return { refused: roomRefusal(sessionId, away, bandOtherRoomText(text, conflict), now()) };
      return { away, body: readDigest(sessionId, env) };
    });
    if (got.refused !== undefined) return got.refused;
    const { away, body } = got;
    if (!away) return null;
    const [header, ...rest] = renderDigest(away, body, env).split("\n");
    const digestBody = rest.join("\n").replace(/^\n+/, "");
    if (!b) return block(cappedReason(header, digestBody, digestPath(sessionId, env)));
    // The hold stays on, so the agent gets its whole contract here too, as with any Band message
    // while away: the away instruction and Band's rules, after the digest. `pending` is not a new
    // turn, so no new-turn reset and nothing written. The digest gets what is left of
    // BAND_CONTEXT_CAP after the fixed parts and the four blank-line joins.
    const before = [bandReplyLine(b.id), PENDING_BAND_TEXT];
    const after = [awayInstruction(away, holdCommand(sessionId), now()), BAND_AWAY_RULES];
    const fixed = [...before, ...after].reduce((n, s) => n + s.length, 0) + 2 * 4;
    const digest = cappedReason(header, digestBody, digestPath(sessionId, env), Math.min(REASON_CAP, BAND_CONTEXT_CAP - fixed));
    return context([...before, digest, ...after].join("\n\n"));
  }
  if (!readAway(sessionId, env) && word?.word !== "brb") {
    if (word?.word === "back") return context(NOT_AWAY_TEXT);
    return b ? bandAside(sessionId, null, b.note, b.shout, env, now()) : null;
  }
  if (word?.word === "back" && !b) {
    const ended = endHold(sessionId, env, now());
    return ended ? { systemMessage: ended.text, ...context(ended.agentText) } : context(NOT_AWAY_TEXT);
  }
  if (word?.word === "back") {
    // A Band `back`: the room check and the release in one lock, so no word lands between them.
    const got = withAwayLock(sessionId, env, () => {
      const away = readAway(sessionId, env);
      if (!away) return { ended: null };
      const conflict = pinConflict(away, readChecklist(sessionId, env), b.room);
      if (conflict) return { refused: roomRefusal(sessionId, away, bandOtherRoomText(text, conflict), now()) };
      return { ended: endHold(sessionId, env, now(), { locked: true }) };
    });
    if (got.refused !== undefined) return got.refused;
    return got.ended ? { systemMessage: got.ended.text, ...context(`${bandReplyLine(b.id)}\n\n${got.ended.agentText}`) } : context(NOT_AWAY_TEXT);
  }
  return withAwayLock(sessionId, env, () => {
    const away = readAway(sessionId, env);
    if (!word) {
      if (b) return bandAside(sessionId, away, b.note, b.shout, env, now());
      if (!away) return null;
      newTurn(sessionId, away, env);
      return context(awayInstruction(away, holdCommand(sessionId), now()));
    }
    // brb
    if (away) {
      // A Band `brb` from a room other than the hold's (or the open list's) is refused like any
      // cross-room word, before the new-turn reset: nothing is written, and the refusal is the one
      // line alone, with no away instruction (it carries the hold's note). Typed words never see a pin.
      const conflict = b ? pinConflict(away, readChecklist(sessionId, env), b.room) : null;
      if (conflict) return roomRefusal(sessionId, null, bandOtherRoomText(text, conflict), now());
      newTurn(sessionId, away, env);
      const at = now();
      const line = alreadyAwayText(away, at);
      const ctx = `${line}\n\n${awayInstruction(away, holdCommand(sessionId), at)}`;
      return { systemMessage: line, ...context(b ? `${bandReplyLine(b.id)}\n\n${ctx}\n\n${BAND_AWAY_RULES}` : ctx) };
    }
    const at = now();
    if (b) {
      const conflict = pinConflict(null, readChecklist(sessionId, env), b.room);
      if (conflict) return roomRefusal(sessionId, null, bandOtherRoomText(text, conflict), at);
    }
    // A digest.md with no hold (left by hand or by pruning) is archived, never adopted by this hold.
    // A failed move is rethrown naming the stranded digest, so the fail-open line says which file
    // to move; no hold is written and the digest stays where it is.
    let orphan;
    try {
      orphan = archiveDigest(sessionId, env, at);
    } catch (err) {
      throw new Error(`could not archive the earlier digest ${digestPath(sessionId, env)}, so no hold was started; move that file aside and send brb again (${err?.message ?? String(err)})`, { cause: err });
    }
    const fresh = freshAway({ since: at, note: word.note, hold: nextHold(sessionId, env), room: b?.room ?? null });
    writeAway(sessionId, fresh, env);
    const notice = word.note ? `${AWAY_NOTICE} (note: ${word.note})` : AWAY_NOTICE;
    if (!b) return block(orphan ? `${notice}\n${orphanArchivedText(orphan)}` : notice);
    const parts = [bandStartedText(b.id, notice), awayInstruction(fresh, holdCommand(sessionId), at), BAND_AWAY_RULES, ...(orphan ? [orphanArchivedText(orphan)] : [])];
    return { systemMessage: notice, ...context(parts.join("\n\n")) };
  });
}

if (invokedDirectly(import.meta.url)) runHook("UserPromptSubmit", import.meta.url, { plugin: "brb", quiet: false });

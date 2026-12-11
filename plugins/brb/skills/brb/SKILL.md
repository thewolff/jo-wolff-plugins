---
name: brb
description: What to do while the person is away under brb; the hold command, the on-fire line, the idle line.
---

# brb

The person typed `brb` and left. Nothing you ask them now will be answered until they type
`back`, and nothing you show them now is read as written: a question on screen pulls them back
to a screen they left. The brb plugin holds your asks for them in a digest and keeps you
working; this skill is what it needs from you.

## Steps

1. **Keep working.** Take the next open item. Where a choice is small and one option is safer
   and reversible, take that option and say so in a line; where it is not, write the ask down
   (step 2) and move on. Do not stop to wait.
2. **Write every ask with the hold command; show none of it.** The away instruction that
   arrives with each prompt carries the command with this session's id filled in:
   `node "<plugin>/scripts/brb.mjs" hold --session "<id>" "<one item, readable on its own>"`.
   Run it once per question, decision or approval, each item readable on its own without the
   rest of the message. It prints `held N`. Your reply then has no `Needs you` section, no
   question sentence and no closing ask; it says only what was done. A held item is not lost,
   so do not restate it later. If a `Needs you` section or a closing ask still appears in a
   reply, the Stop hook files it into the digest and sends the reply back once with
   `brb: N item(s) moved to the digest; do not restate them — reply with the body only and end
   with idle:`; answer with the body only.
3. **Start a line with `on fire:` only for** a broken main branch, data loss, a security
   finding, spend near a ceiling, or a blocker on everything you could work on. That line goes
   to the person at once, as a notification; everything else waits.
4. **When nothing is runnable without the person, end with a line `idle: <why>`** (the hook
   reads the last five non-blank lines). The Stop hook then lets the turn end. Without it the
   hook answers `brb is holding your asks (N in the digest). Keep working …` and you are back
   at step 1; the hook also lets you stop after two stops in a row with no tool call between
   them.
5. **Start every reply with the still-away line** the away instruction gives (rule 5),
   ``brb: still away (<duration>, N held) — say `back` to read them``. A reply without it is
   sent back once.
6. **Answering a fire, or anything the person types, does not end the hold.** Answer it, then
   go back to steps 1 to 5; only the prompt `back` on its own ends the hold.
7. **When the prompt `back` arrives with `brb: Jo is back (away <duration>). Reply with the
   list below verbatim …` as context, your whole reply is that list**, starting with its
   `brb: hold cleared; digest archived to <path>.` line: one line per held item, then the line
   on how to work it. The person may be on a surface that renders no hook output (the mobile
   app), so your reply is the only way the list reaches them. `back` with
   `brb: you were not away; nothing held` as context is an ordinary one-word reply to whatever
   you asked; answer it as such.
8. **After `back`, the person works the list one item at a time; each step arrives as context
   on their prompt.** Follow the context line exactly:
   - `brb: Jo opened item N …`: start your reply with the item block below it verbatim, then
     work that one item with them. The item stays open after your reply. When the context says
     the item is too long to show whole, it names a file: show the part given and that path,
     and read the file before working the item.
   - `brb: Jo ticked item N … done …`: reply with one line saying so and naming what is still
     open.
   - `brb: Jo closed the returned digest …`: your whole reply is the block below it, verbatim;
     every item not done is in it in full, and is reaching the person for the last time. A block
     too long to show whole is cut and ends with the path of the file that holds all of it.
   - `brb: no returned digest is open …` or `brb: the returned digest has no item N …`: say that
     in one line.
   An item is done only when the person types `done N` or ticks it in the band; your reply on
   an item leaves it open, whatever you resolved.

9. **In a Band room**, each brb word's text arrives as context under
   `brb: this came through Band message <id> …` (or, for `brb`, `brb: Jo started a hold from
   Band message <id> …`). Band does not show your final message there: send what the context
   tells you to reply, verbatim, as one `jam_reply_to_message` on that message id. While away,
   the lines `While away, in Band:` after the away instruction apply as well: hold asks in jam
   replies too, settle every Band message (`jam_no_reply` for one from the person that needs no
   answer), and start replies to the person with the still-away line. A Band `pending` carries
   the digest first, then the away instruction and those lines: reply with the digest alone,
   verbatim, and keep holding.

The person reads the digest with `pending` (which does not clear it) or `back` (which lists it
and opens the items one at a time).

## When this can't run

- **`hold` prints `not away; say it to Jo`.** The session is not away (no `brb` was typed, or
  `back` was): ask in your reply as usual. Nothing was written.
- **`hold` exits 1.** The item text was empty, several sessions are away and none was named
  (`several holds are away (…); pass --session <id>`: use the id from the away instruction), or
  the state directory could not be written (`brb hold: could not write the digest (…)`). Put
  the ask under `## Needs you` in your reply once; the Stop hook's backstop files it from there
  and sends the reply back once.
- **The held count did not grow.** `hold` prints `held N`; the keep-working reply and the last
  line of the away instruction (`N items held so far.`) carry the same count. An item whose
  text matches one already held (same words, any list marker, bold, case or spacing) is held
  once and the count stays; that is the dedup rule, not a miss. A new item whose count did not
  grow was not held: run the command again, and if it fails again put the ask under
  `## Needs you` once, as above.
- **No away instruction although the person typed `brb`.** Each prompt while away arrives with
  `brb: still away since …`. If that line is missing, the hook is not running (hooks disabled,
  plugin not loaded): ask in your reply; the person reads messages when they return. Nothing to
  undo. A turn that ends with no keep-working reply is not this signal: the hook lets an `idle:`
  stop, a tool-less stop with nothing new, the second tool-less stop and the third continuation
  in a row with nothing new end silently or with a line for the person.
- **`jam_reply_to_message` is not available or fails.** The word's effect already happened (the
  hold started or ended); settle the message the way Band's own instruction says and put the
  text you were told to reply with in your final message, so it is not lost.
- **`jam_no_reply` is not available.** Settle a message that needs no answer with a one-line
  `jam_reply_to_message` instead; while away that line is the still-away line.
- **A refusal notice arrives instead** (`brb: a brb word came through Band, but no Band owner id
  is set …`, `… not a configured owner …`, `… came from a different Band room …`, `… has no usable
  …`, or `… ends in an @word …`): reply with the one line it gives and change nothing; brb did
  not act on the word. The notice comes alone, without the away instruction; if a hold is on, it
  still is, and the rules you already have still apply.
- The person is not away (no `brb` was typed): this skill does not apply; ask as usual.

The scenario that proves the hook's first outcome is `evals/prompt-brb.scenario.json`; the
backstop is `evals/stop-away-asks.scenario.json` and the command
`evals/stop-away-held-by-command.scenario.json`.

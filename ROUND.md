# Apply a round

This is a prompt. The board's Submit button gives you the line to paste:

> Apply Panelboard round 3 to this project, following /path/to/panelboard/ROUND.md

Everything below is for the AI. PANELBOARD is the folder this file is in. Run every command from the root of the project, or add `--project PATH`. If you would stop and ask and nobody can answer, leave that one thing undone, close it with `--skip` or a reply that says why, and go on.

---

## 1. Read it

```
python3 PANELBOARD/panelboard.py show N
git status
```

The round has `changes` (exact values) and `notes` (words, pinned to something). If files you are about to edit have uncommitted work in them, stop and ask. A round is one commit, with only the code it changed, the ledger, and the reader if you had to update it.

## 2. Apply the changes

For each change, go to its `source` and set the variable to `now`.

- Exactly that value. Do not round it, improve it or adjust others to match. If you think it is wrong, apply it and say so.
- Written the way the old value was written. `raw` has the old text, when it differs from `was`. If the code had `rgb(33 29 23 / 0.06)`, an `oklch()` colour or `Color(red: 0.9, green: 0.36, blue: 0.28)`, keep that notation; if it had a bare number, write a bare number (the unit is there for you, not for the code). Change only the part of the line the variable is. When the source is too coarse to hold the value exactly, use as many digits as it takes.
- Change the variable where it is defined, not where it is used.
- If the value in the code is no longer `was`, someone changed it since. Stop and ask.
- Search for the variable's uses. If nothing uses it, or if another place in the same app repeats its old value for the same purpose, as a literal or under another name, or another theme has its own copy, change nothing more and tell the person in step 7: they will expect to see a difference.

## 3. Answer the notes

A note is a request in words. Find what it points at: `item` starts with `v:` for a variable, `e:` an element, `s:` a screenshot, or is `canvas`; `part` is what was clicked, or how far from the left and the top of the picture. People point loosely and name things loosely. If the words fit only one thing, that is the thing, and the reply says what you took it to be. Do what it asks if it is clear, with the smallest change that covers what it says, at every screen size it applies to. If it is a question, or could mean two things that differ, change nothing and answer it in the reply.

A note about the board itself (rename this card, move it, this rule is wrong, add the one that is folded away) is answered by editing `.panelboard/board.json`, which holds the board's sections, names and sentences and no values. It changes no code.

An element is a drawing of a real part, described in the project's reader. If you change a part that has a drawing, whatever the note was pinned to, change the project's code first, then make the drawing say the same. If a value it names is a variable, move the variable only if the note is about every place that uses it.

## 4. Check

Run the checks that cover what you touched: lint, types, unit tests, a build. Do this before closing, while it is still easy to undo. Leave out any check that would use a database, an account or a service you did not start, and say which you left out. If one fails, see whether it fails without the round too; if so it is not yours: say so and go on. If the project's one big check includes what you must leave out, run its parts instead. If a check fails because it has the old value written in it, update the check in the same commit and say so. A check that states a rule (an inner corner must be smaller than the outer one) is not an old value: leave it as it is, find which change breaks it, and treat that change as below. If it fails for any other reason and you cannot fix it inside the round, put that change back, `--skip` it and say why.

## 5. Close and commit

```
python3 PANELBOARD/panelboard.py close N --reply 'NOTE-ID=what you did'
```

Give every note a `--reply`. This runs the reader, checks that the code now says what was asked, adds one line to `.panelboard/ledger.jsonl` (which it makes in the first round), removes the waiting round file and rebuilds the board. It cannot check notes, so be exact about what you did and did not do. If a value does not match it writes nothing and says which. Fix the code. Only if a change truly should not be made, `--skip 'ID=reason'`. Never edit the round, the ledger or the reader to get past the check. (Correcting a mistake in the words of your own reply, before the commit, is fine.)

It also lists values that moved without being asked for. Each must come from a note. If one does not, you broke something: put the code back and remove that value from the ledger line you just added, and say so.

Then one commit, with the code and the ledger together. Its last paragraph has the line `close` printed, on a line of its own; other trailers may sit beside it:

```
Panelboard round N: a few words

Panelboard-Round: N
```

Do not push unless asked.

## 6. Shoot again

```
python3 PANELBOARD/panelboard.py shoot
```

If no `shoot` is set, use `build` instead. The pictures from before are kept in `.panelboard/cache/before/`, so look at each pair that should have changed, and at any other whose file differs. What you see goes in step 7; the reply is already written. A picture that cannot be taken here, and was missing before, is not a failure. An open board notices by itself. If a picture shows something wrong, do not change the commit: tell the person. They decide in the next round.

## 7. Tell the person

What changed, what you skipped and why, what you answered, which checks ran, whether the pictures were retaken, the commit. Say plainly if a change looks wrong in the new pictures, shows nowhere, or left a twin behind with the old value.

# The data format

Your project's reader prints one JSON object. `panelboard.py build` checks it, puts each value in one plain form, and writes `.panelboard/data.json`, which is the only thing the page reads. A working example is [example/.panelboard/read.py](example/.panelboard/read.py).

```
python3 panelboard.py serve --project example
```

## The object

| Key | Needed | What it is |
|---|---|---|
| `variables` | yes | The list below. |
| `title` | no | The board's name. Falls back to `title` in `panelboard.json`. |
| `elements` | no | Parts drawn from the variables. They follow the sliders. |
| `shots` | no | Screenshots for Assemblies and Final. |
| `fonts` | no | `{"family", "file", "weight", "style"}`. Font files the page should load so it can draw your fonts. |
| `labels` | no | `{"app": "The site", "kinds": {"corner": "Radius"}, "tiers": {"final": "Screens"}}`. Your words instead of the board's. |

A path in `file` is looked for in `.panelboard/` first, then from the project root. A file outside the project is never used, also not through a link.

## A variable

```json
{"kind": "corner", "name": "--radius-lg", "value": 0.625, "unit": "rem", "source": "app/globals.css:35"}
```

| Key | Needed | What it is |
|---|---|---|
| `kind` | yes | See the table below. |
| `name` | yes | The project's own name for it, exactly. |
| `value` | yes, unless `alias` or `from` | The value as the code has it now. |
| `unit` | no | `px`, `rem`, `em`, `pt`, `dp`, `sp`, `%`, `ms`, `s`, or nothing. Keep the code's own unit. `"0.625rem"` as the value also works. |
| `source` | should | The file and line. This is where the AI goes to change it. `build` says when one is missing. |
| `id` | no | Only when two variables share a name, such as a light and a dark one: `"--bg (dark)"`. Must never change between builds, because proposals and the ledger use it. The board shows the id when a name appears twice. |
| `group` | no | Where it belongs, in the project's words. Shown on the card, and a group's cards sit together. |
| `label` | no | A plain name for it. Usually given in the written board instead. |
| `local` | no | Only matters when there is no written board: `true` folds the variable away as a one-off. |
| `what` | no | One line on what it is for. |
| `alias` | no | The name or id of the variable it follows. It has no control of its own and moves with the other. |
| `from` | no | What it is worked out from, when the code has an expression and not a number. See below. |
| `raw` | no | The code's own text for the value, when a person would not recognise `value` in it. The AI that applies a round sees it. |
| `preview` | font families only | A CSS font stack to draw with, when `value` only means something inside the app (`var(--font-x)`). |
| `min` `max` `step` | no | The slider's range, in the variable's own unit. |

### Worked out from others

```json
{"kind": "corner", "name": "Radius.inset", "unit": "pt", "source": "Theme.swift:21",
 "from": ["max(0,", {"var": "Radius.shell"}, "-", {"var": "Space.shell"}, ")"]}
```

For `max(0, shell - space)` in Swift or `calc(var(--radius) - 4px)` in CSS. A list of words and `{"var": name}`, joined by spaces. Such a variable has no slider; it moves with the ones it is made from, and the card says how. `+ - * /`, brackets, `min()`, `max()` and `calc()` are worked out, in one unit; leave `value` out and Panelboard fills it in and marks it `live`. Give such a variable its own `unit`, the same as the ones it is made from. A `var` in the list must be on the board; a constant that is not may be written in as its number, read from the code each time. Anything else (rounding, font metrics, a colour at another variable's opacity) needs a `value` (the number if you can give it, else the code's text) as well as its `from`, and is shown without following. If both are there and they disagree, `build` says so. Like an alias it is not in the ledger: what it is made from is.

### One line of code, several variables

A font in Swift or Compose holds a size, a weight and a design; a colour may hold a light and a dark; an offset a width and a height. Make one variable of each, with the same `source` and `raw` and a name that says which: `Role.title.size`, `Role.title.weight`, `Ink.inset (dark)`. List only the parts the code writes out.

## Kinds

| Kind | Value | Control |
|---|---|---|
| `corner` `spacing` `type-size` `stroke-width` `size` | number and unit | slider |
| `font-weight` | 100 to 900 | slider |
| `opacity` | 0 to 1, or a number with `%` | slider |
| `duration` | number in `ms` or `s` | slider, plays on hover |
| `colour` | hex, `rgb()`, `hsl()`, `oklch()` or `oklab()` | hue, saturation, light, alpha |
| `font-family` | a CSS font list, or the family's name | text field with suggestions |
| `shadow` | CSS shadow: lengths in px or rem, colour as above, any number of layers | down, blur, spread, alpha for each layer |
| `easing` | `cubic-bezier(a, b, c, d)`, a CSS easing word, or four numbers | drag the two handles, plays on hover |

`size` is for a width or height that is not a gap: a page width, a sidebar, an icon. American spellings and common synonyms are accepted: `color`, `radius`, `space`, `font-size`, `weight`, `font`, `stroke`, `border-width`, `ease`.

Any other kind, and any value that cannot be read as its kind (`clamp(...)`, `calc(...)`, a system colour), is shown as a plain labelled value with no control. Use this freely; a variable that is listed and cannot be moved is better than one that is missing. Give it the kind it would have had.

Colours become hex or `rgba()` when built, and a value shown as plain text is marked `plain`. The code's own text is kept in `raw`, so the AI can write the new value the way the old one was written. Colours outside sRGB are clipped for display.

Native apps: print the same thing, with the code's text in `raw`.

| In the code | Print |
|---|---|
| `let gap: CGFloat = 8`, `8.dp`, `13.sp` | the number, with `unit` `pt`, `dp` or `sp`. The unit is for the person; the code keeps its bare number. |
| `Color(red: 0.2, green: 0.4, blue: 0.9)` | `rgb(51 102 230)` |
| `Color.black.opacity(0.18)`, `NSColor(white: 1, alpha: 0.07)` | `rgb(0 0 0 / 0.18)`, `rgb(255 255 255 / 0.07)` |
| `.primary`, a material, a system colour | the code's text. It depends on the appearance and what is behind it, so there is nothing true to draw. |
| `.semibold` | 600 (ultraLight 100, thin 200, light 300, regular 400, medium 500, bold 700, heavy 800, black 900), with `"step": 100` so every stop has a name |
| `design: .monospaced` | `font-family`, with a `preview` stack |
| a `TimeInterval` | `duration` in `s` |
| a shadow of radius 8 at 0, 2 | `0 2px 8px rgba(...)` |
| a spring | `"kind": "spring"` with the code's text. There is no control yet. |
| 999 or `.infinity` for "fully round" | 999 with `"max": 999` |

## An element

| Key | Needed | What it is |
|---|---|---|
| `name` | no | Its title. |
| `id` | no | Falls back to `name`. Two elements may not share one, and notes use it, so it must not change between builds. |
| `what` | no | One line on what it is. |
| `source` | no | The file of the real part. |
| `text` | no | The words in it. |
| `style` | no | CSS, as below. |
| `children` | no | A list of the same shape, inside it. Only `text`, `style` and `children` are used there. |

```json
{"name": "Button", "what": "The main button.", "source": "button.css", "text": "Save",
 "style": {"border-radius": {"var": "--radius-md"}, "padding": [{"var": "--space-2"}, "16px"], "display": "grid"},
 "children": [{"text": "…", "style": {}}]}
```

A `style` value is a word, a `{"var": name}`, or a list of those joined by spaces. For arithmetic, such as a multiple of one spacing unit, join it the same way: `"padding": ["calc(", {"var": "--spacing"}, "* 5)"]`. A card has 296 points of width; a wider part is drawn smaller and says so. There is no HTML and no script in it, and a `url()` that is not on this server is not loaded.

## A screenshot

```json
{"tier": "final", "name": "Home", "file": "shots/home.png", "scale": 2, "corner": 10, "what": "Signed in, one project."}
```

| Key | Needed | What it is |
|---|---|---|
| `tier` | yes | `assemblies` or `final`. |
| `file` | yes | The picture. |
| `name` | no | Its title. |
| `id` | no | Falls back to `name`, then `file`. As for elements. |
| `scale` | no | The pixels per point it was taken at. 1 if left out. |
| `corner` | no | Rounds the picture: a number, or `{"var": name}` to use a variable. |
| `what` | no | One line on what it shows, or on what it needs. |
| `source` | no | Shown above it in place of `file`. |
| `bare` | no | `true` leaves out the backdrop and the shadow. |

`build` adds `taken`, the date, or `missing`. An assembly has a 560 × 400 frame and a screen 1080 × 680; a picture is shown at its own size if it fits and smaller if not, so a very tall piece comes out narrow. The page puts an assembly on a plain tile and a screen on the backdrop, each with a shadow; `"bare": true` leaves a picture alone, for one that already has a background. A file that is not there yet shows as missing, with `what` under it, so say there what it needs.

## The written board

`.panelboard/board.json` says what a person sees: which variables are on the board, in which sections, under what names. The reader says what the code has; this file is the editorial layer over it, written once by the AI that sets the board up and corrected by the person after. It holds words and names of variables, never values. Without it every variable is shown, sorted by kind.

```json
{
  "accent": "--brand",
  "tiers": {"variables": {"title": "Foundations", "about": "The few choices everything is built from."}},
  "sections": [
    {"tier": "origin", "title": "The mark", "rule": "The artwork, as given.",
     "cards": [{"image": "public/logo.svg", "on": "#ffffff", "label": "On paper"}]},
    {"title": "Corner", "rule": "Three corners are chosen. Every other corner is worked out from them.",
     "cards": [
       {"var": "Radius.shell", "label": "Shell corner", "what": "The outside of every panel."},
       {"note": "Capsule", "what": "A pill takes half its height. Never a number."}
     ]}
  ]
}
```

| Key | Needed | What it is |
|---|---|---|
| `sections` | yes | In the order they are shown. They sit side by side, two rows deep. |
| `accent` | no | A colour, or the name of a colour variable. The board's controls and marks take it. |
| `tiers` | no | `{"origin" \| "variables" \| "elements" \| "assemblies" \| "final": {"title", "about"}}`: your word for a tier and the sentence beside it. |

A section:

| Key | Needed | What it is |
|---|---|---|
| `title` | yes | A family of choices: Corner, Space, Type. |
| `rule` | should | One sentence saying what was decided, that the cards under it can be checked against. |
| `tier` | no | `"origin"` puts it in a tier of its own before the variables: the mark and the brand's colours. Left out, it is with the variables. |
| `cards` | yes | A list of the three below. |

A card is one of:

| Card | Keys | What it shows |
|---|---|---|
| a variable | `var` (its name or id), `label`, `what` | The variable under a plain name, with one sentence and its control. `label` and `what` here win over the reader's. A variable can be in one section only. |
| a note | `note` (its title), `what` | A rule that no variable holds. No control. |
| an image | `image` (a file in the project), `on` (the colour behind it, or the name of a colour variable), `label`, `what` | The mark. The file is shown as it is. |

A variable that is in no section is folded under the last one, with a count, and can be opened and proposed like any other. A card shows the label; the side panel shows the code's own name, the file and line, and the code's text. A control with several parts (a colour's, a shadow's) is in the side panel too. `build` refuses a `var` the reader did not find, so the file cannot drift from the code unnoticed, prints how many variables are on the board and how many are folded, and says when a section has more than 8 cards or the board more than 40 variables.

A reader may also print `label` on a variable, or the whole object as `board`; the file wins.

## Files in `.panelboard/`

| File | Commit it | What it is |
|---|---|---|
| `panelboard.json` | yes | `{"panelboard": 1, "title", "reader", "shoot", "backdrop"}`. `reader` and `shoot` are commands run from the project root, as a list of words or one shell line. `backdrop` is a path to a picture in the project, `"desktop"` for your own desktop picture (macOS), `"gradient"`, or null for the photograph that ships with Panelboard. |
| the reader | yes | Prints the object above. Any language. It may keep its elements in a JSON file beside it. |
| `board.json` | yes | The written board, above. |
| `ledger.jsonl` | yes | One line per applied round, in order. |
| `.gitignore` | yes | Ignores everything below. |
| `data.json` | no | The checked output of the reader. It also holds the written board as `board`. The page fetches pictures and fonts by their place in it: `/shots/0`, `/fonts/0`, and a mark as `/images/0`. |
| `draft.json` | no | `{"changes": {id: value}, "notes": {id: note}}`: what has not been submitted. |
| `layout.json` | no | Cards that were dragged. |
| `rounds/NNN.json` | no | A submitted round waiting to be applied. Removed once it is in the ledger. |
| `shots/` | no | Screenshots. |
| `cache/` | no | A copy of your desktop picture when `backdrop` is `"desktop"`, and in `before/` the screenshots as they were before the latest round. |

### A submitted round

```json
{"round": 3, "date": "…", "note": "Softer.",
 "changes": [{"id": "--radius-lg", "name": "--radius-lg", "kind": "corner", "unit": "rem", "source": "app/globals.css:35", "was": 0.625, "now": 0.75}],
 "notes": [{"id": "nmx…", "item": "v:--radius-lg", "label": "--radius-lg", "part": "at 40%, 20%", "text": "Too tight?"}],
 "values": {"every variable's value when it was submitted": "used to see what really changed"}}
```

A change may also have `raw`, the code's own text. A note also has where it is drawn and its colour, which only the page uses. A note marked done is not submitted; it stays on the board. A note's `item` is `v:` and a variable's id, `e:` and an element's, `s:` and a screenshot's, or `canvas`.

### A ledger line

```json
{"round": 3, "date": "2026-01-31", "note": "Softer.", "commit": "Panelboard-Round: 3",
 "changes": [{"id": "--radius-lg", "kind": "corner", "was": 0.625, "now": 0.75, "unit": "rem"}],
 "notes": [{"id": "nmx…", "item": "v:--radius-lg", "label": "--radius-lg", "part": "at 40%, 20%", "text": "Too tight?", "reply": "Loosened the padding too."}],
 "skipped": [{"id": "--text-lg", "asked": 1.25, "why": "Breaks the header."}]}
```

`commit` is the line that round's commit message ends with, not a hash. The ledger is inside that same commit, so it cannot contain its own hash, and a hash would go stale after a rebase. The board finds the real hash by that line; so can you: `git log --grep "Panelboard-Round: 3"`. A change with `"asked": false` was not proposed by a slider; it moved because of a note, or by mistake. `unitWas` is there when the unit changed too. `skipped` is what `--skip` left undone: the value asked for, and why. `was: null` is a variable that is new, `now: null` one that is gone.

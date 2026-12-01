# Set up Panelboard in a project

This is a prompt. Give it to your AI (Claude Code, Codex, any that can read files and run commands), with the path of your project:

> Set up Panelboard in this project, following /path/to/panelboard/SETUP.md

Everything below is for the AI.

---

You are building a design board for an existing project. The board is a local web page that shows the project's own design variables, each on a card with a control. The person moves them and leaves notes; later an AI applies the changes to the code. The code stays the source of truth: the board is generated from it.

In this file, PANELBOARD is the folder this file is in. Leave it where it is. Nothing from it is copied into the project. It needs Python 3.9 or later and nothing else.

Read `PANELBOARD/SCHEMA.md` now. It is the format you will print.

## Rules

- Work from the root of the project (the folder with its repository). Everything you add goes in `.panelboard/` there.
- Do not change the project's code, except in step 2 and only if the person agrees.
- Do not copy source files into `.panelboard/`. It stays where it is even if the project puts working files somewhere else.
- A variable's `name` is the code's own, exactly. The plain name a person reads is its `label`, which you write in step 5.
- Do not commit or push unless the person asks you to.
- Never report a step as done that you did not see work. If you could not do one, say which and why.

## 1. Find the design variables

Look for where this project keeps its numbers: CSS custom properties, a Tailwind theme, SCSS or Less variables, a tokens JSON file, Swift or Kotlin constants, a theme object in JavaScript or Dart. Read the files in full. Look for more than one place: a second stylesheet, dark mode, another theme. Read in pieces if the project limits how much you may read at once.

Write down how many there are, counted with a search you can repeat. You will check the board against this number. Count declarations: a name set in two places counts twice, and a line that will become several variables (a font's size and weight) counts once. A name set only by a framework (a font loader, say) and never in the project's own source does not count. If a search finds nothing, suspect the search: `git grep -E` on a Mac does not know `\s`, so write `[[:space:]]`.

In an app written in Swift, Kotlin or Dart, constants of every sort are declared the same way. A design variable is one a person could judge by looking: a colour, a corner, a gap, a size on screen, type, a shadow, how long something shows or moves. Not a limit, a tolerance, a retry interval, a pixel count for a thumbnail, the parameters of an algorithm, or the geometry of a logo. Decide by what it is for, constant by constant, and keep the list of what you left out: a theme file should be covered whole, other files by the types you name in the reader. Values in an array or a `switch` (a ladder of sizes, the colours of a picker) count when a person chooses among them by eye. Say in step 9 what you left out and why.

Generated files, `node_modules` and vendored libraries do not count. One board is for one app. If the project has several, or an app and a website with its own stylesheet, ask which, or take the main one and say so; the others' variables are not counted. Themes of the same app are.

## 2. If the numbers are scattered

Compare, in the files that style the interface, how many places use a named variable with how many write the number out. If the project has almost no named variables, stop and tell the person: how many, in which files, with a few examples, and the short list of variables you would gather them into. Ask before changing anything. If they agree, do it as a change that alters nothing on screen, on its own, before going on. If they do not agree or cannot answer, go on with the variables that already have names.

A real set of variables with literals beside it is normal, even when one part of the project is mostly literals. Do not stop for that. Report it in step 9, with the variables you would add.

## 3. Start the folder

```
python3 PANELBOARD/panelboard.py init
```

This makes `.panelboard/panelboard.json` and `.panelboard/.gitignore`, which keeps every generated file out of the repository. If the project's own `.gitignore` ignores `.panelboard/` or all dot folders, add an exception so `panelboard.json`, the reader and the ledger are committed. Set `title` to the project's name.

## 4. Write the reader

Write a short script, `.panelboard/read.py` or whatever language suits the project, that opens the source files, finds the variables and prints the JSON object in SCHEMA.md. Then set `reader` in `panelboard.json` to the command that runs it. It is run from the project root. `PANELBOARD_PROJECT` and `PANELBOARD_DIR` are in its environment.

It must:

- Read the real files every time. Never paste values into the script: after a round is applied the reader is how Panelboard checks the code.
- Give `source` as `file:line`, worked out when it runs.
- Give every variable a kind. Choose by what the variable is used for, not only by its name. A colour is a colour whatever it is called.
- List every variable found in step 1, including those the board can only show as plain text.
- Use `alias` when a variable is set to another one that is on the board. If it points to something that is not (a font loaded by a framework, say), give the text as written, and for a font also a `preview` and an entry in `fonts` if the font file is in the project.
- Use `from` when a variable is an expression of others (`shell - space`, `calc(var(--radius) - 4px)`). Never print only the answer: its slider would ask the AI to write a number over the expression.
- Split a line that holds several values (a font's size and weight, a light and a dark colour) into one variable each. See SCHEMA.md.
- Give each copy its own `id` when a name is set more than once (`:root` and `.dark`, light and dark asset catalogs). The main one keeps its name as its id.
- Ignore comments and anything that only looks like a variable.

Parse as simply as the source allows: line by line with a regular expression is fine for a theme block, but check for values that run over several lines. In a language with nested types, blank out the comments and strings first, follow the braces to know which type a line is in, name the variable by its whole path (`Theme.Radius.shell`), and find what a bare name means by looking in the types around it, inside out. A local variable inside a function is not one. A computed constant is an expression: use `from`.

Keep the reader quick and free of the project's build: it runs on every `build` and `close`. It proves what the source says, not that the source compiles. That is what the project's own checks are for.

Then run it until it is clean:

```
python3 PANELBOARD/panelboard.py build
```

It prints a count per kind. Compare with step 1: every declaration you counted is on the board, or on your list of what you left out. Where no line is split the totals are equal. Fix every variable that landed in a kind it does not belong to, and look at each value listed as plain text: is it truly unreadable, or is your reader at fault?

## 5. Write the board

If the project already has a style guide, a tokens document, or tests that hold its design values, read them first and use their words and their grouping. The board should agree with what the project already says about itself.

The reader finds everything. This step decides what a person sees. It is the part that makes the board worth opening, so give it the most thought.

Without it the board is an inventory: every variable, sorted by kind, under the names the code uses. With it the board is the project's design system on one page: a few sections, each a decision the design made, each card a plain name, one sentence and one control. Write `.panelboard/board.json`. SCHEMA.md has the format; `PANELBOARD/example/.panelboard/board.json` is a small one.

Work in this order.

**a. Find the system.** Read how the variables are used, not only where they are declared. You are looking for the few choices everything else is built from: the scale of gaps, the corners, the type sizes and weights, the colours, the strengths of line and shade, how things move. Most projects have five to eight such families. A family is a section.

**b. Choose what goes in.** A variable belongs on the board if changing it would change the look of the whole product, or of many parts of it. Leave out, without guilt:

- a value one view or one component uses for itself (a dialog's width, one icon's size, one animation's timing);
- copies: when several names hold the same value for the same reason, show one. If the others are set to it, show that one. If they are separate numbers that only happen to agree, pick the most used, say in its `what` that it moves that one place only, and report the copies in step 9;
- anything nothing uses. Search for a use of every variable you mean to show. An unused one is folded and reported;
- anything worked out from the others, unless seeing it teaches the rule (then one card is enough);
- sizes of things that are simply their own size.

Everything you leave out stays on the board, folded under the last section, and can still be proposed. The board says so itself, in a line at the top with both counts, so nobody takes it for the whole list. Nothing is lost by leaving it out, and every card you add makes the rest harder to read. Aim for three to eight cards in a section and under forty variables on the board. `build` prints how many are on the board and how many are folded, and says when a section or the board is crowded; believe it. A family with one or two variables joins its nearest neighbour ("Corner and shadow") and does not get a section to itself.

**Three questions every board answers.** A person looks for these first, so check each before you go on.

- *What is the type set in?* The Type section opens with the font families, before any size or weight. If the families are variables, place them first. If the project names no family because it uses the system's font, say that in a `note` card that opens the section ("Set in the system font: SF Pro on a Mac"), and add a second for a brand typeface that lives only in artwork or on the marketing site. Sizes and weights without the typeface are half an answer.
- *What are the marks?* All of them, in the first tier: see f.
- *What are the icons?* If the project has its own icons (a folder of SVGs, a symbol set, glyphs drawn in code), give them a section of `image` cards: the eight to sixteen the interface leans on most, on the ground they are drawn for, with a plain name as `label` ("Pen circle", not `penCircle`), as in d. Icons that are files are used as they are. Icons drawn in code have no file, so write a small script beside the reader that draws them to `.panelboard/images/` with the project's own drawing code (never your own redrawing), and commit the script with the pictures it draws. Draw them in the colour they wear on a light ground, on a transparent background, and give `on` the nearest plain colour if the real ground is a material. Pictures and notes do not count toward a crowded section; only variables do. If the project only uses a library's icons (SF Symbols, Lucide, Material), do not copy them in: one `note` card names the library and the weight or size used. If you cannot get the project's own icons onto the board, say so in step 9; do not leave the section out silently.

**c. State the rule of each section.** One sentence under its title that says what was decided, in a way that could be broken: "Four steps, each double the last. No other gap exists." "Three corners are chosen. Every other corner is worked out from them." Read it from the values and how they are used. If the values follow no rule, say what is true ("Seven sizes, from 11 to 40") and tell the person in step 9 that the family has no rule yet; that is a finding, not a failure. Never write a rule the code does not keep.

**d. Name each card as a person would.** `label` is what a designer would call it out loud: "Shell corner", "Base", "Strong", not `Radius.shell` or `--space-2`. Use the project's own word when it is already plain, and the same kind of word across a section (Hair, Tight, Base, Loose; not Hair, Small, 8, Wide). `what` is one short sentence on where it is used or what it is for: "The outside of every panel." "Between a picture and its words." Find that by looking at what uses it. Do not restate the name, the kind or the value.

**Two systems in one project.** A product and its marketing site, or two themes, often keep separate sets under different names. Do not interleave them. Give the main one the board; put the second in its own clearly named sections after it, or leave it folded with one note saying it exists. Never show the same colour twice: if a brand colour opens the board in the first tier, the sections after it show what is different, not the same swatch again.

**e. Add a note where a rule has no number.** A card with `note` and `what` says something that no variable holds: "Capsule: a pill takes half its height. Never a number." Use it for a rule the code follows by construction. One or two on a board, not one per section.

**f. Open with what is given.** If the project has a logo or mark as a file in the repository, and brand colours, put them in sections with `"tier": "origin"`: the mark as `image` cards on the ground it is drawn for, and the two to six colours the brand is made of. This tier comes first on the board. Use the files as they are; never redraw, recolour or stand in for someone's artwork. Show every form of the mark that is in use, each as its own card, the main one first: the mark in each colour it is supplied in, each on the ground that colour is for; the wordmark or lockup; the app icon; the small form (a menu-bar or toolbar mark, a favicon). Look for them where they ship (the app's resources, the site's images, the icon set), not only beside the main file. A person expects to see all of their marks here, and one card reads as "the rest were missed". Before showing a file, check it is current: read the project's brand document if it has one, and leave out anything it calls retired, old or an exploration, and any file nothing in the product uses. If you cannot tell whether a mark is current, do not show it; ask about it in step 9. An old mark on the board is worse than a missing one. `on` is the ground it is drawn for, as a colour variable's name where there is one. A brand colour that is only written out in the code, with no name, cannot be a card: say so in step 9. If there is no mark in the repository, leave it out and say so.

**g. Give the board the project's colour.** Set `accent` to the brand's main colour, by variable name. The board's sliders and marks take it. Leave it out if the project has no clear one, or if it is too pale to see on a light page.

**h. Say what the tiers are in the project's words**, if it has them. `tiers` lets you rename "Variables" to "Foundations" or "Tokens" and write the one sentence beside it.

Then check every sentence you wrote against the code, one by one. This is where a board goes wrong: a rule that sounds right and a `what` that names a place the variable is not used. For each `rule`, read the values: is it true of every card under it? For each `what`, open a place that uses the variable: is that what it says? Delete or rewrite anything you cannot point to. A plain true sentence beats a good false one.

Then `build` again and read your own board as a stranger would: can each section's rule be checked against its cards by eye? Does any card need the code to be understood? Would the person miss a card that is folded away? Fix what fails.

The person will correct this, and that is the point of a board: names and rules are theirs to decide. Write a first version worth correcting, and in step 9 show them the sections and rules as a short list and ask what is wrong with it. When they answer, edit `board.json`; it is a plain file meant to be edited by hand or by you.

## 6. Describe some elements

Add three to eight `elements` to the reader's output (they may be kept in a JSON file beside the reader that it reads and passes on, as the example's `parts.json` is; commit that file): the project's most used parts (a button, a card, a text field, a heading with body text), drawn with its own variables. Look at the real components and use the same variables they use. Where a component uses a literal, use the literal. For a native app this is a likeness in CSS: `-apple-system` for the system font, points as px, and a plain colour where the app has a material; say so in `what`. These are what make a moved slider visible, so choose parts that between them use most of the variables.

## 7. Set up the screenshots

There are two tiers of pictures and a person must be able to tell them apart at a glance.

- **Assemblies are single pieces**: one toolbar, one panel, one card, one dialog, cropped to its own edge with nothing behind it. The board puts each on the same plain tile, so the row reads as a set. Three to six of them, all in the same appearance (all light or all dark) unless the pair is the point.
- **Final is whole screens**: the complete window or page, with believable content in it, as a person meets it. The board puts each on a desktop picture. Two to four of them.

A piece never goes in Final, and a whole window never goes in Assemblies. Never photograph an empty state as a screen (a blank canvas, an empty list): fill it with made-up content first, because an empty window says nothing about the design. If the only pictures you can get are poor (tiny, blank, a test's leftover background), take fewer; one good screen beats six bad ones, and a tier with no pictures simply says so.

Write a script that takes them and saves PNGs in `.panelboard/shots/`, and set it as `shoot` in `panelboard.json`. It should run unattended with one command, because it runs after every round.

- **Web:** start the project's dev server and use the browser automation it already has (Playwright, Puppeteer, Cypress). If it has none, use an installed Chrome: `"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --hide-scrollbars --force-device-scale-factor=2 --window-size=1280,800 --screenshot=out.png URL`. Do not add a dependency to the project without asking.
  - If the project's test configuration starts databases or other services, do not use that configuration. Write a small script that uses the same library and the installed Chrome (in Playwright, `channel: 'chrome'`).
  - Use a free port, and stop the server and the processes it started, also when the script fails. Give every wait a limit. If the framework rewrites tracked files when it runs, put them back.
  - Hide what is not the interface (a framework's development badge, a cookie banner), turn animations off, and let fonts load. Something that depends on scrolling needs scrolling to, and sticky headers cover tall pieces.
  - Crop assemblies to the element, not the window.
- **iPhone or iPad:** the simulator. `xcrun simctl io booted screenshot out.png`.
- **A project that can draw its views in its own tests** (snapshot tests, an offscreen render): use those. They need no running app and no permission, and leave the person's own copy alone. A picture that already has a background is `"bare": true`.
- **Mac app:** the app needs a way to show a window in a known state. Leave a copy the person is using alone: if you cannot tell yours from theirs, or the project's rules forbid it, skip this. `screencapture -o -x -l WINDOW-ID out.png` captures one window without its shadow. This needs Screen Recording permission, which only the person can give.
- **Anything else:** use what the platform has, or ask the person for pictures and leave `shoot` null.

Use made-up or demo content, and skip a fixture that reads like real personal, account or payment details even when it is invented: a board gets shared. If a server you did not start could supply real data, point the app somewhere that does not answer, in the server and in the browser (block its requests to that address), so no real content is ever photographed. If a screen needs a login, a database or a key you do not have, or does not work, do not work around it: list that screen in `shots` with the file name it will have, put what it needs in `what`, and tell the person. A missing picture shows as missing and breaks nothing. Stop any server you started.

List the pictures in the reader's `shots`. Do not draw a background into them. If a test stood a piece on a painted ground, crop to the piece by the test's own margin and give the picture the piece's own corner as `corner` (a variable's name works), so the ground does not show in the corners. A whole window photographed by a test comes out with square corners, because the system rounds a window only on screen: give it the platform's window corner as `corner` (16 on current macOS), or it sits on the backdrop like a sheet of paper. The page puts each whole screen on a backdrop: the picture named in `backdrop` in `panelboard.json`, else the photograph that ships with Panelboard. If the project has a desktop picture of its own that its site or its marketing already uses, you may name that file in `backdrop`, and say in step 9 which picture it is so the person can confirm they have the right to it; if in doubt, leave it null. `"desktop"` uses the person's own desktop picture (macOS; copied only into the ignored `.panelboard/cache/`), and only if they ask for it.

## 8. Open it and check

```
python3 PANELBOARD/panelboard.py shoot      (if you set one)
python3 PANELBOARD/panelboard.py serve
```

`serve` does not return: run it in the background, wait for the line with the address, and stop it when you have looked. Use `--port` if that port is taken.

Open http://localhost:4870 if you have a browser (a headless one counts); if not, fetch `/api/state` and check that `data.variables` has them and `data.board.sections` is what you wrote, and fetch `/shots/0` for the first picture and `/images/0` for the first mark. Look for: the sections you wrote, in order, each with its rule; the folded line under them with the count of what was left out; no card saying it could not be drawn; no errors in the console. Zoom out until the whole Variables tier is on screen: it should fit, and read as a page of a style guide. If you have a browser, move a slider, see "Proposed", and press Undo.

If the project checks its own formatting or lint, run those checks. If they complain about `.panelboard/`, fix the script you wrote, or tell the person which line to add to the checker's ignore file. (Prettier does not read `.panelboard/.gitignore`, so it checks the generated files too: the line is `.panelboard` in `.prettierignore`.) Do not edit its configuration yourself.

Run `git status`. The only new files should be in `.panelboard/` (build products the project already ignores are fine), and none of `data.json`, `draft.json`, `shots/` or `cache/` should be listed.

## 9. Tell the person

- How many variables, by kind, and how that compares with your count.
- The board as you wrote it: each section's title and rule, and the names of its cards, as a short list. Ask what they would rename, move, add or drop. Say which families have no rule yet.
- How many variables are on the written board and how many are folded away.
- What you left out and why, and what is shown as plain text and why.
- Which screenshots work and which need something from them.
- How to open it: `python3 PANELBOARD/panelboard.py serve` from the project, with the real path.
- The files you added, to commit when they choose.
- The literals you noticed in step 2, and any questions you would have asked.

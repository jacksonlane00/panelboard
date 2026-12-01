# Panelboard

Panelboard shows a project's own design variables (colours, corners, spacing, type, shadows, timing) as cards on a canvas, read from the code. You move sliders and pin notes, then press Submit, and your AI applies that round to the code as one commit. Every round is kept as a short list of old and new values, so you can see what changed and go back.

![The board for a Mac app: its mark and colours, then sections of variables, each with a rule and a few cards](docs/board.png)

The board for Seen, a Mac app written in Swift. An AI set it up from [SETUP.md](SETUP.md) alone: it chose the sections, wrote each rule and named each card. Further down the same board, single pieces of the app and then whole screens, photographed by the app's own tests:

![Pieces of the app on plain tiles, then whole windows with content on a desktop photograph](docs/board-screens.png)

Below, the same for Masthead, a web app.

![The board for a web app, set up the same way](docs/board-web.png)

**It shows the main design variables, not every one.** A board of everything is an inventory nobody reads, so your AI chooses the few dozen the design is built from and says so at the top of the board. Every other value the code names is still there, folded away one click down, and can be changed the same way.

## Start

You need a Mac or Linux, Python 3.9 or later, and an AI that can read files and run commands (Claude Code, Codex, or another). Put this folder anywhere outside your project, then tell the AI, in your project:

> Set up Panelboard in this project, following /path/to/panelboard/SETUP.md

It finds your variables, writes a small script that reads them, and takes screenshots of your app. After that:

```
python3 /path/to/panelboard/panelboard.py serve
```

To look around first, without a project: `python3 panelboard.py serve --project example`

## What is on the board

If your project has a mark and brand colours, they come first, in a tier called Origin.

1. **Variables.** The few choices the design is built from, in sections: a title, the rule that section follows, and a handful of cards. A card has a plain name, one sentence and one control, and says whether you are looking at what the app has or at a proposal. Your AI writes these sections when it sets the board up, and you correct them. Everything else the code names is folded away underneath, a click away.
2. **Elements.** A few parts drawn from those variables. They move with the sliders.
3. **Assemblies.** Screenshots of pieces of your interface, on a backdrop.
4. **Final.** Screenshots of whole screens, on a backdrop.

Drag the canvas to pan, pinch or ⌘-scroll to zoom, drag a card to move it, press N to pin a note to a spot, ⌘Z to undo.

## A round

Submit freezes your proposals and notes into a numbered round and gives you one line to paste to your AI. It changes the code, and `panelboard.py close` reads the code back: if any value is not exactly what you asked for, the round does not close. It reads the source and does not build it; the prompt has the AI run your own checks. Then the Proposed tags and the notes clear, and the round moves to History.

In History, **Undo this round** proposes that round's old values again, and **Go back to here** proposes everything as it stood after that round. Both make a draft for you to submit. Nothing touches the code on its own, and no copy of your code is kept: the ledger only holds values.

## What it adds to your project

One folder, `.panelboard/`. Nothing else, and no dependency.

| File | Size | In git |
|---|---|---|
| `panelboard.json`, the settings | under 1 KB | yes |
| the reader your AI writes, with the elements | 2 to 15 KB | yes |
| `board.json`, the sections, names and sentences | 2 to 6 KB | yes |
| the screenshot script, if there is one | a few KB | yes |
| `ledger.jsonl`, one line per round | under 1 KB for a typical round | yes |
| `.gitignore` | under 1 KB | yes |
| built data, drafts, waiting rounds, screenshots | whatever they take | no, ignored |

Panelboard itself is a page (HTML, CSS, JavaScript, no libraries), one Python script, four documents, an example, its tests and a photograph. It sends nothing anywhere: no account, no analytics, the server only answers this computer, and the page is not allowed to fetch from any other. If your repository is public, what you commit is public like the rest of it: the settings, the reader and the screenshot script, the ledger with every value, note and reply, and the `Panelboard-Round` line in each round's commit message. The file name `.panelboard/panelboard.json` can be searched for.

## Honest limits

- **Screenshots do not react to sliders.** Variables and Elements do. Assemblies and Final show what is built, and change when the pictures are taken again after a round.
- **Native apps need their own way of taking pictures.** The board reads Swift constants as well as CSS (Kotlin and Dart have not been tried), but someone has to decide which constants are design, and showing a Mac or iPhone app in a known state is work only that project can do.
- **Elements are drawn with CSS.** For a native app they are a likeness, not the real control.
- **It is as good as its reader.** If your design values are scattered through the code without names, gathering them comes first, and the AI will ask.
- **Twelve kinds have controls.** Others, and values like `clamp()` or a system colour, are shown but not adjustable. There is no spring yet. A value worked out from others (`shell - space`) follows them but has no slider of its own.
- **Your AI does the applying.** Values are checked. What it did with your notes is for you to look at.
- **Whole screens sit on the photograph in this folder** unless the project names its own picture. Your own desktop picture can be asked for on macOS.
- **macOS and Linux.** The commands in `panelboard.json` are run as written: `python3`, or `/bin/sh` for one given as a line. It is built and tested on macOS; Linux should work and has not been tried. Windows is not supported.
- **One person, one computer.** A draft is a file on your machine and is not shared. The server is for local use.
- **The reader and the screenshot script are programs.** `build` and `serve` run the commands in `panelboard.json`, so treat someone else's project as you would any code you run.

## Files

`board.html`, `board.css` and `board.js` the page. `panelboard.py` the local server and the checks. [SCHEMA.md](SCHEMA.md) the data format and the written board. [SETUP.md](SETUP.md) and [ROUND.md](ROUND.md) the prompts. `example/` a small project with a board, to look at or to try a round on. `tests/` run with `python3 -m unittest discover tests`. `backdrop.jpg` the photograph, by Jackson Lane, free to use; see [LICENSE](LICENSE). The rest is MIT.

## Credits

The page's look follows the guidance in [unslop](https://github.com/heydamir/unslop) by Damir Sokolovsky, CC BY 4.0. No text or code was taken from it. Seven of the values it suggests are used: two shadows, the easing curve and four greys.

#!/usr/bin/env python3
"""Panelboard: the small local program behind the board. Python 3.9+, nothing to install.

Run from the root of the project whose design variables you want on the board:

  panelboard.py init              make .panelboard/ with a starting config
  panelboard.py build             run the project's reader, check what it says, write data.json
  panelboard.py serve             build, then serve the board at http://localhost:4870 until stopped
  panelboard.py show N            print submitted round N
  panelboard.py close N           after the code is changed: check every value, write the ledger
      --skip 'ID=reason'          a proposal that was deliberately not applied (repeatable)
      --reply 'NOTE-ID=text'      an answer to a pinned note (repeatable)
  panelboard.py shoot             run the project's screenshot command

  --project DIR   the project root (default: here)
  --board DIR     the board's folder (default: PROJECT/.panelboard)
  --port N        for serve (default: 4870)
"""
import argparse
import ast
import colorsys
import datetime
import hashlib
import json
import math
import mimetypes
import os
import pathlib
import re
import shutil
import subprocess
import sys
import threading
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = pathlib.Path(__file__).resolve().parent
FORMAT = 1
MAIN_BOARD = 40  # more written-up variables than this and build says the board is crowded
SECTION = 8  # and the same for one section

# The kinds with a control. board.js draws the same list, under KINDS; tests/ checks the two agree.
NUMERIC = {"corner", "spacing", "type-size", "font-weight", "opacity", "stroke-width", "duration", "size"}
KINDS = NUMERIC | {"colour", "font-family", "shadow", "easing"}
SYNONYMS = {
    "color": "colour",
    "radius": "corner",
    "space": "spacing",
    "font-size": "type-size",
    "weight": "font-weight",
    "font": "font-family",
    "stroke": "stroke-width",
    "border-width": "stroke-width",
    "ease": "easing",
}
TIERS = ("assemblies", "final")
IGNORE = """\
# Made by Panelboard, rebuilt at will. The ledger, the config and the reader are the parts to commit.
data.json
draft.json
layout.json
rounds/
shots/
cache/
__pycache__/
*.tmp
"""
POLICY = "; ".join((
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self'",
    "font-src 'self'",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
))
MAX_BODY = 4_000_000


class Stop(Exception):
    """Something the person has to fix. Printed without a traceback."""


# ---------- files and commands ----------

def read_json(path, default=None):
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text("utf-8"))
    except ValueError as e:
        raise Stop(f"{path} is not valid JSON: {e}")


def write(path, text):
    """Write a whole file, or nothing: an interruption never leaves half of one."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(text, "utf-8")
    os.replace(tmp, path)


def dump(path, obj):
    write(path, json.dumps(obj, indent=2, ensure_ascii=False) + "\n")


def output_of(args, cwd, timeout=10):
    """What a command prints, or nothing if it cannot be run."""
    try:
        done = subprocess.run(args, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              encoding="utf-8", errors="replace", timeout=timeout)
    except (OSError, subprocess.TimeoutExpired):
        return ""
    return done.stdout if done.returncode == 0 else ""


def now_text():
    return datetime.datetime.now().astimezone().isoformat(timespec="seconds")


def plural(n, word):
    return f"{n} {word}" if n == 1 else f"{n} {word}s"


# ---------- values: one plain form per kind, so what was asked can be compared with what the code now says ----------
#
# The forms written here are the ones board.js reads back (its `rgba`, `layers` and `workOut`):
#   colour   #rrggbb, or rgba(r, g, b, a)
#   shadow   "[inset ]Xpx Ypx BLURpx SPREADpx rgba(r, g, b, a)", layers joined by ", "
#   easing   [x1, y1, x2, y2]
# Both also hold the same rule for when two values are the same (`same` here, `sameValue` there).

NAMED_COLOURS = {"transparent": "#00000000", "black": "#000", "white": "#fff"}
NAMED_EASE = {
    "linear": [0, 0, 1, 1],
    "ease": [.25, .1, .25, 1],
    "ease-in": [.42, 0, 1, 1],
    "ease-out": [0, 0, .58, 1],
    "ease-in-out": [.42, 0, .58, 1],
}


def num(x):
    x = round(float(x), 4)
    return int(x) if x == int(x) else x


def is_number(x):
    return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)


def split_outside_brackets(text, at_space=False):
    """Split on commas, or on spaces, that are not inside brackets."""
    out, depth, part = [], 0, ""
    for c in text:
        depth += (c == "(") - (c == ")")
        if depth == 0 and (c.isspace() if at_space else c == ","):
            out.append(part)
            part = ""
        else:
            part += c
    return [p.strip() for p in out + [part] if p.strip()]


def colour(text):
    """Any hex, rgb, hsl, oklch or oklab colour as (r, g, b, a), 0-255 and 0-1. None if it is something else."""
    if not isinstance(text, str):
        return None
    text = text.strip().lower()
    text = NAMED_COLOURS.get(text, text)
    m = re.fullmatch(r"#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})", text)
    if m:
        digits = m[1] if len(m[1]) > 4 else "".join(c * 2 for c in m[1])
        r, g, b = (int(digits[i:i + 2], 16) for i in (0, 2, 4))
        return r, g, b, round(int(digits[6:8], 16) / 255, 3) if len(digits) == 8 else 1
    m = re.fullmatch(r"(rgba?|hsla?|oklch|oklab)\((.*)\)", text)
    if not m:
        return None
    try:
        return colour_function(m[1], re.split(r"[\s,/]+", m[2].strip()))
    except (ValueError, IndexError, OverflowError):
        return None


def colour_function(name, parts):
    def part(i, whole=1.0):
        p = parts[i]
        if p == "none":
            return 0.0
        return float(p[:-1]) / 100 * whole if p.endswith("%") else float(p.replace("deg", ""))

    if name.startswith("rgb"):
        rgb = [part(i, 255) for i in range(3)]
    elif name.startswith("hsl"):
        sat, light = (part(i) if parts[i].endswith("%") else part(i) / 100 for i in (1, 2))
        rgb = [c * 255 for c in colorsys.hls_to_rgb(part(0) % 360 / 360, light, sat)]
    elif name == "oklch":
        chroma, hue = part(1, 0.4), math.radians(part(2))
        rgb = oklab_to_rgb(part(0), chroma * math.cos(hue), chroma * math.sin(hue))
    else:
        rgb = oklab_to_rgb(part(0), part(1, 0.4), part(2, 0.4))
    alpha = part(3) if len(parts) > 3 else 1.0
    r, g, b = (int(min(255, max(0, c)) + .5) for c in rgb)
    return r, g, b, round(min(1, max(0, alpha)), 3)


def oklab_to_rgb(light, a, b):
    """Björn Ottosson's OKLab conversion, with the sRGB curve."""
    long_, mid, short = ((light + x * a + y * b) ** 3 for x, y in (
        (.3963377774, .2158037573), (-.1055613458, -.0638541728), (-.0894841775, -1.291485548)))
    linear = (4.0767416621 * long_ - 3.3077115913 * mid + .2309699292 * short,
              -1.2684380046 * long_ + 2.6097574011 * mid - .3413193965 * short,
              -.0041960863 * long_ - .7034186147 * mid + 1.707614701 * short)
    return [255 * srgb_curve(max(0, x)) for x in linear]


def srgb_curve(x):
    return 12.92 * x if x <= .0031308 else 1.055 * x ** (1 / 2.4) - .055


def rgba_text(c):
    return "rgba(%d, %d, %d, %s)" % (*c[:3], num(c[3]))


def colour_text(c):
    return "#%02x%02x%02x" % c[:3] if c[3] >= 1 else rgba_text(c)


def shadow(text):
    """A CSS shadow as a list of [x, y, blur, spread, colour, inset]. None if it cannot be read."""
    if not isinstance(text, str):
        return None
    layers = [shadow_layer(layer) for layer in split_outside_brackets(text)]
    return layers if layers and all(layers) else None


def shadow_layer(text):
    lengths, tint, inset = [], None, False
    for token in split_outside_brackets(text, at_space=True):
        m = re.fullmatch(r"(-?(?:\d+\.?\d*|\.\d+))(px|rem|em|pt)?", token)
        if m and len(lengths) < 4:
            lengths.append(num(float(m[1]) * (16 if m[2] in ("rem", "em") else 1)))
        elif token == "inset":
            inset = True
        elif colour(token):
            tint = colour(token)
        else:
            return None
    if len(lengths) < 2 or tint is None:
        return None
    return [*(lengths + [0, 0])[:4], tint, inset]


def shadow_text(layers):
    return ", ".join(("inset " if inset else "") + f"{x}px {y}px {blur}px {spread}px {rgba_text(tint)}"
                     for x, y, blur, spread, tint, inset in layers)


def easing(value):
    if isinstance(value, str):
        value = value.strip()
        if value in NAMED_EASE:
            return NAMED_EASE[value]
        m = re.fullmatch(r"cubic-bezier\(([^)]*)\)", value)
        value = m[1].split(",") if m else None
    try:
        return [num(x) for x in value] if value and len(value) == 4 else None
    except (TypeError, ValueError, OverflowError):
        return None


def number(kind, value, unit):
    """A number and its unit. '0.25rem' is split; a word such as 'bold' becomes its number. None if it is neither."""
    if is_number(value):
        return num(value), unit
    if not isinstance(value, str):
        return None
    value = value.strip()
    if kind == "font-weight" and value in ("normal", "bold"):
        return (400 if value == "normal" else 700), unit
    m = re.fullmatch(r"(-?(?:\d+\.?\d*|\.\d+))\s*([a-z%]*)", value, re.I)
    return (num(m[1]), unit or m[2]) if m else None


def calculate(text):
    """What an expression comes to: + - * / brackets, min(), max() and calc(). None if it is anything else."""
    operators = {ast.Add: lambda a, b: a + b, ast.Sub: lambda a, b: a - b,
                 ast.Mult: lambda a, b: a * b, ast.Div: lambda a, b: a / b}
    functions = {"min": min, "max": max, "calc": lambda x: x}

    def walk(node):
        if isinstance(node, ast.Constant) and type(node.value) in (int, float):
            return node.value
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.USub):
            return -walk(node.operand)
        if isinstance(node, ast.BinOp):
            return operators[type(node.op)](walk(node.left), walk(node.right))
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.args and not node.keywords:
            function = functions[node.func.id]
            args = [walk(a) for a in node.args]
            return args[0] if len(args) == 1 else function(*args)
        raise ValueError
    try:
        return num(walk(ast.parse(text.strip(), mode="eval").body))
    except (SyntaxError, ValueError, LookupError, TypeError, ArithmeticError, RecursionError, MemoryError):
        return None


def work_out(parts, by_id, unit):
    """The number a `from` list comes to, in one unit. board.js has the same, so that it moves with a slider."""
    out = []
    for p in parts:
        if isinstance(p, dict):
            got = number("size", by_id[p["var"]].get("value"), by_id[p["var"]].get("unit", ""))
            if not got or got[1] not in ("", unit):
                return None
            out.append(f"({got[0]!r})")
        else:
            out.append(p)
    text = " ".join(out)
    if unit:
        text = re.sub(rf"(?<=[\d.]){re.escape(unit)}(?![\w%])", "", text)
    return calculate(text)


def settle(v):
    """Put a variable's value in the board's form. One that cannot be is kept as plain text and marked `plain`."""
    kind, value = v["kind"], v["value"]
    if kind in NUMERIC:
        got = number(kind, value, v.get("unit", ""))
        if got:
            v["value"], v["unit"] = got
            return
    elif kind in ("colour", "shadow"):
        read, text = (colour, colour_text) if kind == "colour" else (shadow, shadow_text)
        got = read(value)
        if got:
            v["value"] = text(got)
            if value != v["value"]:
                v.setdefault("raw", value)
            return
    elif kind == "easing":
        got = easing(value)
        if got:
            v["value"] = got
            return
    elif kind == "font-family" and isinstance(value, str) and value.strip():
        return
    v["plain"] = True
    if isinstance(value, str):
        v["unit"] = ""  # it is inside the text
    elif not is_number(value):
        v["value"] = json.dumps(value)


def same(kind, a, b):
    """Whether two values mean the same thing, allowing for rounding and for how each was written."""
    if a is None or b is None:
        return a is b
    if kind in NUMERIC:
        x, y = number(kind, a, ""), number(kind, b, "")
        if x and y:
            return near(x[0], y[0])
    if kind == "colour":
        x, y = colour(a), colour(b)
        if x and y:
            return same_colour(x, y)
    if kind == "easing":
        x, y = easing(a), easing(b)
        if x and y:
            return all(near(p, q) for p, q in zip(x, y))
    if kind == "shadow":
        x, y = shadow(a), shadow(b)
        if x and y:
            return len(x) == len(y) and all(same_layer(m, n) for m, n in zip(x, y))
    return flat(a) == flat(b)


def near(a, b):
    return abs(a - b) < 5e-4


def same_colour(a, b):
    return all(abs(p - q) <= 1 for p, q in zip(a[:3], b[:3])) and abs(a[3] - b[3]) < .006


def same_layer(a, b):
    return all(abs(p - q) < 5e-3 for p, q in zip(a[:4], b[:4])) and same_colour(a[4], b[4]) and a[5] == b[5]


def flat(value):
    text = re.sub(r"\s+", " ", str(value).replace('"', "").replace("'", ""))
    return re.sub(r"\s*,\s*", ",", text).strip()


def say(value, unit=""):
    if value is None:
        return "nothing"
    return (", ".join(map(str, value)) if isinstance(value, list) else str(value)) + (unit or "")


# ---------- checking what a project's reader printed ----------

class Check:
    """Goes over the reader's output once, puts it in the board's form, and collects what is wrong with it."""

    def __init__(self, data, find, title):
        self.data = data
        self.find = find
        self.errors, self.warnings = [], []
        self.by_id, self.by_name = {}, {}
        if not isinstance(data, dict) or not isinstance(data.get("variables"), list):
            raise Stop("The reader's output needs a `variables` list. See SCHEMA.md.")
        data["title"] = data["title"] if isinstance(data.get("title"), str) and data["title"] else title

    def run(self):
        self.variables()
        self.stop_if_wrong()
        self.aliases()
        self.stop_if_wrong()
        for v in self.by_id.values():
            if v.get("value") is not None:
                settle(v)
        self.derived()
        self.written()
        self.labels()
        self.elements()
        self.shots()
        self.fonts()
        self.stop_if_wrong()
        self.crowded()
        return self.data, self.warnings

    def crowded(self):
        """A board is read at a glance or not at all: say so when the main one is long or unwritten."""
        everything = list(self.by_id.values())
        if "board" not in self.data:
            if len(everything) > 12:
                self.warnings.append("there is no board file yet, so every variable is shown, sorted by kind. "
                                     "Write .panelboard/board.json (SETUP.md, step 5)")
            return
        main = sum(1 for v in everything if v.get("placed"))
        if main > MAIN_BOARD:
            self.warnings.append(f"{main} variables are on the main board. Past {MAIN_BOARD} it stops reading as a "
                                 "design system: keep the ones the design is built from")
        for sec in self.data["board"]["sections"]:
            # A row of icons or marks is read as one picture, and a note is a sentence, so only variables crowd.
            count = sum(1 for card in sec["cards"] if "var" in card)
            if count > SECTION:
                self.warnings.append(f"section {sec.get('title')!r} has {count} cards. "
                                     f"More than {SECTION} is usually two ideas: split it, or leave some folded away")

    def stop_if_wrong(self):
        if not self.errors:
            return
        count = len(self.errors)
        more = f"\n  and {count - 12} more" if count > 12 else ""
        found = plural(len(self.data["variables"]), "variable")
        raise Stop(f"The reader's output cannot be used. It has {found}.\n  " + "\n  ".join(self.errors[:12]) + more)

    # ---- small checks ----

    def texts(self, thing, label, *keys):
        """Each of these may be left out or be text. Anything else is reported and dropped."""
        for k in keys:
            if thing.get(k) is None:
                thing.pop(k, None)
            elif not isinstance(thing[k], str):
                self.errors.append(f"{label}: `{k}` must be text")
                thing.pop(k)

    def list_of_objects(self, key, word):
        """An optional top-level list. Entries that are not objects are reported and left out."""
        items = self.data.get(key)
        if items is not None and not isinstance(items, list):
            self.errors.append(f"`{key}` must be a list")
        items = items if isinstance(items, list) else []
        for i, x in enumerate(items):
            if not isinstance(x, dict):
                self.errors.append(f"{word} {i + 1} must be an object")
        self.data[key] = [x for x in items if isinstance(x, dict)]
        return self.data[key]

    def give_id(self, thing, word, names, *choices):
        """Its own id, or the first of these that it has. Two things may not share one."""
        thing["id"] = str(next((c for c in (thing.get("id"), *choices) if isinstance(c, (str, int)) and c != ""), ""))
        if thing["id"] in names:
            self.errors.append(f"two {word}s share the id {thing['id']!r}")
        names.add(thing["id"])

    def named(self, name):
        """The variable a reference means: by id first, then by name."""
        return (self.by_id.get(name) or self.by_name.get(name)) if isinstance(name, str) else None

    def link(self, ref, says):
        """Point a {"var": name} at the variable's id."""
        hit = self.named(ref.get("var"))
        if hit:
            ref["var"] = hit["id"]
        else:
            self.errors.append(f"{says} {ref.get('var')!r}, which is not on the board")
        return hit

    # ---- variables ----

    def variables(self):
        for i, v in enumerate(self.data["variables"]):
            if not isinstance(v, dict) or not all(isinstance(v.get(k), str) and v[k] for k in ("name", "kind")):
                self.errors.append(f"variable {i + 1} needs a `name` and a `kind`")
                continue
            self.variable(v)
        for v in self.by_id.values():
            self.by_name.setdefault(v["name"], v)

    def variable(self, v):
        v["kind"] = SYNONYMS.get(v["kind"], v["kind"])
        v["id"] = str(v.get("id") or v["name"])
        self.texts(v, v["id"], "unit", "source", "group", "what", "raw", "preview", "alias", "label")
        for k in ("min", "max", "step"):
            if v.get(k) is not None and not is_number(v[k]):
                self.errors.append(f"{v['id']}: `{k}` must be a number")
        parts = v.get("from")
        if parts is not None and not (isinstance(parts, list) and any(isinstance(p, dict) for p in parts)
                                      and all(isinstance(p, (dict, str)) for p in parts)):
            self.errors.append(f"{v['id']}: `from` is a list of words and at least one {{\"var\": name}}")
        if v["id"] in self.by_id:
            self.errors.append(f"two variables share the id {v['id']!r} (the same name in two places, "
                               "such as light and dark, needs an `id` each)")
        if v.get("value") is None and not v.get("alias") and not parts:
            self.errors.append(f"{v['id']} has no value")
        if not v.get("source"):
            self.warnings.append(f"{v['id']} has no source")
        if not isinstance(v.get("local", False), bool):
            self.errors.append(f"{v['id']}: `local` is true or false")
        self.by_id[v["id"]] = v

    def aliases(self):
        for v in self.by_id.values():
            if v.get("alias"):
                hit = self.named(v["alias"])
                if not hit:
                    self.errors.append(f"{v['id']} follows {v['alias']!r}, which is not on the board")
                else:
                    v["alias"] = hit["id"]
        if self.errors:
            return
        for v in self.by_id.values():
            at, passed = v, set()
            while at.get("alias"):
                if at["id"] in passed:
                    self.errors.append(f"{v['id']} follows itself in a circle")
                    break
                passed.add(at["id"])
                at = self.by_id[at["alias"]]
            else:
                if at is not v:
                    v["value"], v["unit"] = at.get("value"), at.get("unit", "")

    def derived(self):
        """Values worked out from others, each after the ones it is made from."""
        done, under_way = set(), []

        def visit(v):
            if v["id"] in done or not (v.get("from") or v.get("alias")):
                return
            if v["id"] in under_way:
                self.errors.append(f"{v['id']} is worked out from itself, in a circle")
                return
            under_way.append(v["id"])
            if v.get("from"):
                hits = [self.link(p, f"{v['id']} is worked out from") for p in v["from"] if isinstance(p, dict)]
                for hit in hits:
                    if hit:
                        visit(hit)
                if all(hits):
                    self.derive(v)
            else:
                target = self.by_id[v["alias"]]
                visit(target)
                v["value"], v["unit"] = target.get("value"), target.get("unit", "")
            under_way.pop()
            done.add(v["id"])
        for v in self.by_id.values():
            visit(v)

    def derive(self, v):
        got = work_out(v["from"], self.by_id, v.get("unit", "")) if v["kind"] in NUMERIC else None
        told = v.get("value")
        v["live"] = got is not None and (told is None or same(v["kind"], told, got))
        if told is None and got is None:
            self.errors.append(f"{v['id']}: its `from` cannot be worked out, so it needs a `value`")
        elif told is None:
            v["value"] = got
        elif got is not None and not v["live"]:
            self.warnings.append(f"{v['id']}: its `from` comes to {got}, the reader says {told}")

    # ---- everything else ----

    def labels(self):
        labels = self.data.get("labels")
        if labels is None:
            self.data.pop("labels", None)
            return
        if not isinstance(labels, dict):
            self.errors.append("`labels` must be an object")
            return
        self.texts(labels, "labels", "app")
        for k in ("kinds", "tiers"):
            words = labels.get(k)
            if words is None:
                labels.pop(k, None)
            elif not isinstance(words, dict) or not all(isinstance(w, str) for w in words.values()):
                self.errors.append(f"labels: `{k}` must be an object of words")

    # ---- the written board: sections in plain words, and which variables go in them ----

    def written(self):
        b = self.data.get("board")
        self.data["images"] = []
        if b is None:
            self.data.pop("board", None)
            return
        if not isinstance(b, dict):
            self.errors.append("the board file must be an object. See SCHEMA.md")
            self.data.pop("board")
            return
        self.texts(b, "board", "accent")
        if b.get("accent"):
            hit = self.named(b["accent"])
            c = colour(hit.get("value") if hit else b["accent"])
            if c:
                b["accent"] = colour_text(c)
            else:
                self.errors.append(f"board: `accent` is a colour or a colour variable, not {b['accent']!r}")
        tiers = b.get("tiers")
        if tiers is not None and not (isinstance(tiers, dict) and all(isinstance(t, dict) for t in tiers.values())):
            self.errors.append("board: `tiers` is an object of {\"title\", \"about\"}")
            b.pop("tiers")
        for name, t in (b.get("tiers") or {}).items():
            self.texts(t, f"board tier {name}", "title", "about")
        sections = b.get("sections")
        if not isinstance(sections, list) or not all(isinstance(x, dict) for x in sections):
            self.errors.append("board: `sections` must be a list of objects")
            b["sections"] = []
            return
        placed = set()
        for i, sec in enumerate(sections):
            label = f"board section {sec.get('title') or i + 1}"
            self.texts(sec, label, "title", "rule", "tier")
            if not sec.get("title"):
                self.errors.append(f"board section {i + 1} needs a `title`")
            if sec.get("tier") not in (None, "origin", "variables"):
                self.errors.append(f"{label}: `tier` is \"origin\" or left out")
            cards = sec.get("cards")
            if not isinstance(cards, list) or not all(isinstance(c, dict) for c in cards):
                self.errors.append(f"{label}: `cards` must be a list of objects")
                sec["cards"] = []
                continue
            for card in cards:
                self.card(card, label, placed)

    def card(self, card, label, placed):
        self.texts(card, label, "var", "label", "what", "note", "image", "on")
        if card.get("var"):
            hit = self.named(card["var"])
            if not hit:
                self.errors.append(f"{label}: {card['var']!r} is not a variable the reader found")
            elif hit["id"] in placed:
                self.errors.append(f"{label}: {hit['id']} is already in another section")
            else:
                placed.add(hit["id"])
                card["var"] = hit["id"]
                hit["placed"] = True
                for k in ("label", "what"):
                    if card.get(k):
                        hit[k] = card.pop(k)
        elif card.get("image"):
            if card.get("on"):
                hit = self.named(card["on"])
                c = colour(hit.get("value") if hit else card["on"])
                if c:
                    card["on"] = colour_text(c)
                else:
                    self.errors.append(f"{label}: `on` is a colour or a colour variable, not {card['on']!r}")
            if not self.find(card["image"]):
                self.warnings.append(f"{label}: {card['image']} is not there")
            self.data["images"].append({"file": card["image"]})
            card["image"] = len(self.data["images"]) - 1
        elif not card.get("note"):
            self.errors.append(f"{label}: a card needs a `var`, a `note` or an `image`")

    def elements(self):
        names = set()
        for i, e in enumerate(self.list_of_objects("elements", "element")):
            label = f"element {i + 1}"
            self.texts(e, label, "name", "what", "source")
            self.element(e, label)
            self.give_id(e, "element", names, e.get("name"), i + 1)

    def element(self, e, label, depth=0):
        if depth > 20:
            self.errors.append(f"{label} is nested too deep")
            return
        style, children, text = e.get("style"), e.get("children"), e.get("text")
        if text is not None and not (isinstance(text, str) or is_number(text)):
            self.errors.append(f"{label}: `text` must be text")
        if style is not None and not isinstance(style, dict):
            self.errors.append(f"{label}: `style` must be an object")
            style = None
        if children is not None and not isinstance(children, list):
            self.errors.append(f"{label}: `children` must be a list")
            children = None
        for prop, value in (style or {}).items():
            for part in value if isinstance(value, list) else [value]:
                if isinstance(part, dict):
                    self.link(part, f"{label}: {prop} uses")
                elif not isinstance(part, str) and not is_number(part):
                    self.errors.append(f"{label}: {prop} must be text, a number or {{\"var\": name}}")
        for child in children or []:
            if isinstance(child, dict):
                self.element(child, label, depth + 1)
            else:
                self.errors.append(f"{label}: each of its `children` must be an object")

    def shots(self):
        names = set()
        for i, s in enumerate(self.list_of_objects("shots", "shot")):
            label = f"shot {i + 1}"
            self.texts(s, label, "file", "name", "what", "source")
            if s.get("tier") not in TIERS or not s.get("file"):
                self.errors.append(f"{label} needs a `file`, and a `tier` of \"assemblies\" or \"final\"")
                continue
            self.give_id(s, "shot", names, s.get("name"), s["file"])
            if s.get("scale") is not None and not (is_number(s["scale"]) and s["scale"] > 0):
                self.errors.append(f"shot {s['id']}: `scale` must be a number above 0")
            if isinstance(s.get("corner"), dict):
                self.link(s["corner"], f"shot {s['id']}: corner uses")
            elif s.get("corner") is not None and not is_number(s["corner"]):
                self.errors.append(f"shot {s['id']}: `corner` must be a number or {{\"var\": name}}")
            path = self.find(s["file"])
            s["missing"] = not path
            if path:
                s["taken"] = datetime.datetime.fromtimestamp(path.stat().st_mtime).strftime("%Y-%m-%d")
            else:
                self.warnings.append(f"shot {s['id']}: {s['file']} is not there")

    def fonts(self):
        for i, f in enumerate(self.list_of_objects("fonts", "font")):
            self.texts(f, f"font {i + 1}", "family", "file", "style")
            if not f.get("family") or not f.get("file"):
                self.errors.append(f"font {i + 1} needs a `family` and a `file`")
                continue
            f["weight"] = str(f["weight"]) if is_number(f.get("weight")) else f.get("weight")
            self.texts(f, f"font {i + 1}", "weight")
            if not self.find(f["file"]):
                self.warnings.append(f"font {f['family']}: {f['file']} is not there")


# ---------- the board's folder ----------

class Board:
    def __init__(self, project, board=None):
        self.project = pathlib.Path(project).resolve()
        self.dir = pathlib.Path(board or self.project / ".panelboard").resolve()
        self.lock = threading.RLock()
        self.git_head = None
        self.desktop = None

    def path(self, name):
        return self.dir / name

    def find(self, name):
        """A file the project names, in the board's folder or the project. Nothing outside those two is given out."""
        if not isinstance(name, str) or not name or "\0" in name:
            return None
        for base in (self.dir, self.project):
            p = (base / name).resolve()
            if p.is_relative_to(base) and p.is_file():
                return p
        return None

    def config(self):
        c = read_json(self.path("panelboard.json"))
        if c is None:
            raise Stop(f"There is no {self.path('panelboard.json')}. Run `panelboard.py init` in the project first.")
        if not isinstance(c, dict) or c.get("panelboard") != FORMAT:
            found = c.get("panelboard") if isinstance(c, dict) else None
            raise Stop(f"panelboard.json is for format {found}; this copy of Panelboard reads format {FORMAT}.")
        return c

    def init(self):
        self.dir.mkdir(parents=True, exist_ok=True)
        reader = self.path("read.py")
        if self.project in self.dir.parents:
            reader = reader.relative_to(self.project)
        settings = {"panelboard": FORMAT, "title": self.project.name, "reader": ["python3", str(reader)],
                    "shoot": None, "backdrop": None}
        lines = ",\n".join(f"  {json.dumps(k)}: {json.dumps(v)}" for k, v in settings.items())
        made = []
        for name, text in (("panelboard.json", "{\n" + lines + "\n}\n"), (".gitignore", IGNORE)):
            if not self.path(name).exists():
                write(self.path(name), text)
                made.append(name)
        print(f"{self.dir}: " + (", ".join(made) + " written" if made else "already set up, nothing changed"))

    # ---- the project's own commands ----

    def command(self, which):
        """The command under `reader` or `shoot` in panelboard.json: a list of words, or one shell line."""
        cmd = self.config().get(which)
        if not cmd:
            raise Stop(f"`{which}` is not set in {self.path('panelboard.json')}.")
        if isinstance(cmd, str):
            return ["/bin/sh", "-c", cmd]
        if isinstance(cmd, list) and all(isinstance(w, str) for w in cmd):
            return cmd
        raise Stop(f"`{which}` in panelboard.json must be a list of words, or one shell line.")

    def run(self, which, capture=False):
        args = self.command(which)
        env = dict(os.environ, PANELBOARD_DIR=str(self.dir), PANELBOARD_PROJECT=str(self.project))
        try:
            done = subprocess.run(args, cwd=self.project, env=env, stdout=subprocess.PIPE if capture else None,
                                  encoding="utf-8", errors="replace", timeout=600)
        except (OSError, subprocess.TimeoutExpired) as e:
            raise Stop(f"The {which} command could not be run ({' '.join(args)}): {e}")
        if done.returncode:
            raise Stop(f"The {which} command stopped with code {done.returncode}: {' '.join(args)}")
        return done.stdout

    def read(self):
        """What the reader says, checked and put in one form."""
        out = self.run("reader", capture=True)

        def refuse(word):
            raise ValueError(f"{word} is not a JSON number")
        try:
            data = json.loads(out, parse_constant=refuse)
        except (ValueError, RecursionError) as e:
            raise Stop(f"The reader must print one JSON object and nothing else. {e}")
        written = read_json(self.path("board.json")) if self.path("board.json").exists() else None
        if written is not None and isinstance(data, dict):
            data["board"] = written
        return Check(data, self.find, self.config().get("title") or self.project.name).run()

    def build(self):
        data, warnings = self.read()
        with self.lock:
            dump(self.path("data.json"), data)
        kinds = [v["kind"] for v in data["variables"]]
        counts = sorted({k: kinds.count(k) for k in kinds}.items(), key=lambda x: -x[1])
        print(f"{plural(len(kinds), 'variable')}: " + ", ".join(f"{n} {k}" for k, n in counts))
        print(f"{plural(len(data['elements']), 'element')}, {plural(len(data['shots']), 'screenshot')}")
        if "board" in data:
            placed = sum(1 for v in data["variables"] if v.get("placed"))
            sections = plural(len(data["board"]["sections"]), "section")
            print(f"The written board: {placed} of them in {sections}, {len(kinds) - placed} folded away")
        other = sorted(set(kinds) - KINDS)
        if other:
            print("Kinds the board shows as plain values, with no slider: " + ", ".join(other))
        plain = [v["id"] for v in data["variables"] if v.get("plain") and v["kind"] in KINDS]
        if plain:
            print("Values it could not read as their kind, shown as plain text: " + ", ".join(plain))
        for w in warnings[:20]:
            print("Check: " + w)

    def shoot(self):
        self.read()  # so a broken reader is found before the pictures are taken, not after
        self.command("shoot")
        self.keep_shots()
        self.run("shoot")
        self.build()

    def keep_shots(self):
        """The pictures as they were before the latest round, kept so the new ones can be compared with them."""
        latest = str(max([e["round"] for e in self.ledger()], default=0))
        marker, old = self.path("cache") / "before-round", self.path("cache") / "before"
        kept = marker.read_text("utf-8") if marker.exists() else None
        if not self.path("shots").is_dir() or kept == latest:
            return
        shutil.rmtree(old, ignore_errors=True)
        shutil.copytree(self.path("shots"), old)
        write(marker, latest)

    # ---- draft, rounds, ledger ----

    def data(self):
        return read_json(self.path("data.json"))

    def draft(self):
        d = read_json(self.path("draft.json"), {})
        return {"changes": d.get("changes", {}), "notes": d.get("notes", {})}

    def ledger(self):
        p = self.path("ledger.jsonl")
        out = []
        for i, line in enumerate(p.read_text("utf-8").splitlines() if p.exists() else []):
            if line.strip():
                try:
                    out.append(json.loads(line))
                except ValueError as e:
                    raise Stop(f"{p} line {i + 1} cannot be read: {e}")
        return out

    def in_ledger(self, n):
        return any(e["round"] == n for e in self.ledger())

    def round_path(self, n):
        return self.path("rounds") / f"{n:03d}.json"

    def pending(self):
        """The round waiting to be applied. A file left behind by an interrupted close does not count."""
        files = sorted(self.path("rounds").glob("*.json")) if self.path("rounds").is_dir() else []
        waiting = [r for r in map(read_json, files) if not self.in_ledger(r["round"])]
        return waiting[0] if waiting else None

    def patch(self, p):
        """Save what the page changed: one key at a time, None to remove it."""
        sent = {k: p.get(k) or {} for k in ("changes", "notes", "layout")}
        if not all(isinstance(x, dict) for x in sent.values()):
            raise Stop("Each of `changes`, `notes` and `layout` must be an object.")

        def merge(into, changes):
            for k, v in changes.items():
                if v is None:
                    into.pop(k, None)
                else:
                    into[k] = v
        with self.lock:
            if sent["changes"] or sent["notes"]:
                d = self.draft()
                merge(d["changes"], sent["changes"])
                merge(d["notes"], sent["notes"])
                dump(self.path("draft.json"), d)
            if sent["layout"]:
                layout = read_json(self.path("layout.json"), {})
                merge(layout, sent["layout"])
                dump(self.path("layout.json"), layout)

    def submit(self, note):
        """Freeze the proposals and the open notes into a round. Notes marked done stay on the board."""
        with self.lock:
            if self.pending():
                raise Stop("A round is already waiting to be applied.")
            d, variables = self.draft(), self.data()["variables"]
            by_id = {v["id"]: v for v in variables}
            changes = [self.asked(by_id[k], now) for k, now in d["changes"].items()
                       if k in by_id and not same(by_id[k]["kind"], by_id[k]["value"], now)]
            done = {k: t for k, t in d["notes"].items() if t.get("done")}
            in_order = sorted(d["notes"].items(), key=lambda x: x[1].get("at", ""))
            notes = [dict(t, id=k) for k, t in in_order if k not in done]
            if not changes and not notes:
                raise Stop("There is nothing to submit yet.")
            n = max([e["round"] for e in self.ledger()], default=0) + 1
            values = {v["id"]: [v["kind"], v.get("value"), v.get("unit", "")] for v in variables if own_value(v)}
            dump(self.round_path(n), {"round": n, "date": now_text(), "note": note if isinstance(note, str) else "",
                                      "changes": changes, "notes": notes, "values": values})
            dump(self.path("draft.json"), {"changes": {}, "notes": done})
            return n

    @staticmethod
    def asked(v, now):
        """One change, as it is written in a round."""
        change = {"id": v["id"], "name": v["name"], "kind": v["kind"], "unit": v.get("unit", ""),
                  "source": v.get("source"), "was": v["value"], "now": now}
        if v.get("raw"):
            change["raw"] = v["raw"]
        return change

    def withdraw(self):
        """Put a waiting round back into the draft. What was proposed since wins."""
        with self.lock:
            r = self.pending()
            if not r:
                raise Stop("No round is waiting.")
            d = self.draft()
            for c in r["changes"]:
                d["changes"].setdefault(c["id"], c["now"])
            for t in r["notes"]:
                d["notes"].setdefault(t["id"], {k: v for k, v in t.items() if k != "id"})
            dump(self.path("draft.json"), d)
            self.round_path(r["round"]).unlink()

    def show(self, n):
        """Print a waiting round, without what only the page needs."""
        r = read_json(self.round_path(n))
        if r is None:
            raise Stop(f"Round {n} is not waiting.")
        drawing = {"x", "y", "fx", "fy", "lx", "ly", "at", "pen", "done"}
        r["notes"] = [{k: v for k, v in t.items() if k not in drawing} for t in r["notes"]]
        r.pop("values", None)
        print(json.dumps(r, indent=1, ensure_ascii=False))

    # ---- closing a round ----

    def close(self, n, skips, replies):
        with self.lock:
            r = self.waiting(n)
            self.check_flags(r, skips, replies)
            data, _ = self.read()
            by_id = {v["id"]: v for v in data["variables"]}
            self.check_applied(r, by_id, skips)
            changes = self.moved(r, by_id)
            entry = self.entry(r, changes, skips, replies)
            # The ledger first, in one step. If this stops half way, the round is recorded: closing again adds nothing.
            ledger = self.path("ledger.jsonl")
            before = ledger.read_text("utf-8") if ledger.exists() else ""
            write(ledger, before + json.dumps(entry, ensure_ascii=False) + "\n")
            dump(self.path("data.json"), data)
            self.round_path(n).unlink()
        self.report(entry, ledger)

    def waiting(self, n):
        if self.in_ledger(n):
            if self.round_path(n).exists():
                self.round_path(n).unlink()
            raise Stop(f"Round {n} is already in the ledger. Nothing was written again.")
        r = read_json(self.round_path(n))
        if r is None:
            raise Stop(f"Round {n} is not waiting.")
        return r

    @staticmethod
    def check_flags(r, skips, replies):
        n = r["round"]
        ids, notes = sorted(c["id"] for c in r["changes"]), [t["id"] for t in r["notes"]]
        for k in skips:
            if k not in ids:
                raise Stop(f"--skip {k}: that is not in round {n}. It has: {', '.join(ids) or 'no variables'}")
        for k in replies:
            if k not in notes:
                raise Stop(f"--reply {k}: that is not a note in round {n}. It has: {', '.join(notes) or 'no notes'}")

    @staticmethod
    def check_applied(r, by_id, skips):
        wrong = []
        for c in r["changes"]:
            v = by_id.get(c["id"])
            if c["id"] in skips:
                continue
            if not v:
                wrong.append(f"{c['id']}: the reader no longer finds it")
            elif v.get("unit", "") != c["unit"] or not same(c["kind"], v.get("value"), c["now"]):
                wrong.append(f"{c['id']}: asked for {say(c['now'], c['unit'])}, "
                             f"the code says {say(v.get('value'), v.get('unit', ''))} ({v.get('source')})")
        if wrong:
            raise Stop(f"Round {r['round']} is not applied yet:\n  " + "\n  ".join(wrong)
                       + "\nChange the code, or pass --skip 'ID=reason' for one that should not be done."
                       + " Nothing was written.")

    @staticmethod
    def moved(r, by_id):
        """What really changed since the round was submitted, including a variable changed because of a note."""
        asked = {c["id"] for c in r["changes"]}
        new = [k for k, v in by_id.items() if k not in r["values"] and own_value(v)]
        out = []
        for k in [*r["values"], *new]:
            kind, was, unit_was = r["values"].get(k, [None, None, ""])
            v = by_id.get(k)
            now = v.get("value") if v else None
            unit = v.get("unit", "") if v else unit_was
            kind = kind or v["kind"]
            if unit == unit_was and same(kind, was, now):
                continue
            change = {"id": k, "kind": kind, "was": was, "now": now, "unit": unit}
            if unit != unit_was and was is not None:
                change["unitWas"] = unit_was
            if k not in asked:
                change["asked"] = False
            out.append(change)
        return out

    @staticmethod
    def entry(r, changes, skips, replies):
        """The round's line in the ledger."""
        notes = []
        for t in r["notes"]:
            note = {k: t[k] for k in ("id", "label", "item", "part", "text") if t.get(k)}
            if replies.get(t["id"]):
                note["reply"] = replies[t["id"]]
            notes.append(note)
        asked = {c["id"]: c["now"] for c in r["changes"]}
        return {"round": r["round"], "date": now_text()[:10], "note": r.get("note", ""),
                "commit": f"Panelboard-Round: {r['round']}", "changes": changes, "notes": notes,
                "skipped": [{"id": k, "why": why, "asked": asked[k]} for k, why in skips.items()]}

    def report(self, entry, ledger):
        n = entry["round"]
        print(f"Round {n} is in the ledger: {plural(len(entry['changes']), 'value')} changed, "
              f"{len(entry['skipped'])} skipped, {plural(len(entry['notes']), 'note')}.")
        for c in entry["changes"]:
            doubt = "   (not asked for by a slider: from a note, or a mistake?)" if c.get("asked") is False else ""
            print(f"  {c['id']}: {say(c['was'], c.get('unitWas', c['unit']))} -> {say(c['now'], c['unit'])}{doubt}")
        if self.project in ledger.parents:
            what = f"the changed code and {ledger.relative_to(self.project)} together"
        else:
            what = f"the changed code (the ledger is outside this project, in {ledger})"
        print(f"\nCommit {what}, with this line in the message's last paragraph:\n\nPanelboard-Round: {n}")

    # ---- what the page is given ----

    def commits(self):
        """Each applied round's commit, found by the line its message carries, so a rebase cannot make it wrong."""
        out = output_of(["git", "log", "-n", "2000", "--extended-regexp", "--grep=^Panelboard-Round: [0-9]+$",
                         "--format=%h%x00%B%x01"], self.project)
        found = {}
        for record in out.split("\x01"):
            short, _, body = record.strip().partition("\x00")
            for n in re.findall(r"^Panelboard-Round: (\d+)$", body, re.M):
                found.setdefault(int(n), short)
        return found

    def head_log(self):
        """The file git writes to at each commit, in a list, so a round's commit shows as soon as it is made."""
        if self.git_head is None:
            where = output_of(["git", "rev-parse", "--git-path", "logs/HEAD"], self.project).strip()
            self.git_head = [self.project / where] if where else []
        return self.git_head

    def stamp(self):
        """Changes when anything the page shows has changed."""
        files = [self.path(f) for f in ("data.json", "draft.json", "layout.json", "ledger.jsonl")]
        files += sorted(self.path("rounds").glob("*.json")) if self.path("rounds").is_dir() else []
        h = hashlib.sha1()
        for p in files + self.head_log():
            if p.exists():
                s = p.stat()
                h.update(f"{p.name} {s.st_mtime_ns} {s.st_size};".encode())
        return h.hexdigest()[:12]

    def state(self):
        with self.lock:
            data = self.data()
            if data is None:
                raise Stop("The board is not built yet. Run `panelboard.py build`.")
            at = self.commits()
            r = self.pending()
            if r:
                r.pop("values", None)
            return {
                "data": data,
                "draft": self.draft(),
                "layout": read_json(self.path("layout.json"), {}),
                "round": r,
                "ledger": [dict(e, hash=at.get(e["round"])) for e in self.ledger()],
                "stamp": self.stamp(),
                "backdrop": self.backdrop()[1],
                "guide": str(HERE / "ROUND.md"),
                "key": str(self.dir),
            }

    def backdrop(self):
        """The picture behind screenshots, and what it is: the one named in the config, else the photograph that
        ships with Panelboard, and if none can be read, a gradient the page draws. The person's own desktop
        picture is used only when the config asks for "desktop": macOS answers with a file that is often not
        the picture on screen (a dynamic or stock wallpaper), and a board that guessed looked wrong."""
        want = self.config().get("backdrop")
        if want == "gradient":
            return None, "gradient"
        if want and want not in ("photo", "desktop"):
            p = self.find(want)
            if p:
                return p, "file"
        if want == "desktop":
            p = self.desktop_picture()
            if p:
                return p, "desktop"
        p = HERE / "backdrop.jpg"
        return (p, "photo") if p.is_file() else (None, "gradient")

    def desktop_picture(self):
        """The person's desktop picture, copied into the board's ignored cache folder. macOS only, else None."""
        if self.desktop is None:
            copied = copy_desktop_picture(self.path("cache")) if sys.platform == "darwin" else None
            self.desktop = [copied] if copied else []
        return self.desktop[0] if self.desktop else None


def own_value(v):
    """Whether a variable has a value of its own to change, rather than one that follows from others."""
    return not v.get("alias") and not v.get("from")


def copy_desktop_picture(cache):
    script = ('ObjC.import("AppKit"); '
              "ObjC.unwrap($.NSWorkspace.sharedWorkspace.desktopImageURLForScreen($.NSScreen.mainScreen).path)")
    picture = output_of(["osascript", "-l", "JavaScript", "-e", script], cache.parent).strip()
    if not picture or not os.path.isfile(picture):
        return None
    cache.mkdir(parents=True, exist_ok=True)
    out = cache / "desktop.jpg"
    try:
        done = subprocess.run(["sips", "-s", "format", "jpeg", "-s", "formatOptions", "80", "-Z", "2560",
                               picture, "--out", str(out)], capture_output=True, timeout=30)
    except (OSError, subprocess.TimeoutExpired):
        return None
    return out if done.returncode == 0 and out.is_file() else None


# ---------- the local server: this computer only ----------

PAGE = {"/": ("board.html", "text/html; charset=utf-8"),
        "/board.css": ("board.css", "text/css; charset=utf-8"),
        "/board.js": ("board.js", "text/javascript; charset=utf-8")}


class Handler(BaseHTTPRequestHandler):
    board = None  # set by serve

    def log_message(self, *args):
        pass

    def do_GET(self):
        self.answer(self.get)

    def do_POST(self):
        self.answer(self.post)

    def answer(self, fn):
        if not self.from_this_page():
            return self.send(403, {"error": "Panelboard only answers its own page."})
        try:
            fn(urllib.parse.urlparse(self.path).path)
        except Stop as e:
            self.send(409, {"error": str(e)})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as e:
            self.send(500, {"error": f"{type(e).__name__}: {e}"})

    def from_this_page(self):
        """Only a page this server sent may talk to it: not another site, and not a name pointed at this computer."""
        host = self.headers.get("Host") or ""
        origin = self.headers.get("Origin")
        if host.rsplit(":", 1)[0] not in ("localhost", "127.0.0.1"):
            return False
        return not origin or urllib.parse.urlparse(origin).netloc == host

    def send(self, code, body, kind="application/json"):
        body = body if isinstance(body, bytes) else json.dumps(body, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", POLICY)
        self.end_headers()
        self.wfile.write(body)

    def send_file(self, p):
        if not p:
            return self.send(404, {"error": "That file is not there."})
        self.send(200, p.read_bytes(), mimetypes.guess_type(p.name)[0] or "application/octet-stream")

    def get(self, path):
        if path in PAGE:
            name, kind = PAGE[path]
            return self.send(200, (HERE / name).read_bytes(), kind)
        if path == "/favicon.ico":
            return self.send(204, b"", "image/x-icon")
        if path == "/api/state":
            return self.send(200, self.board.state())
        if path == "/api/stamp":
            return self.send(200, {"stamp": self.board.stamp()})
        if path == "/backdrop":
            return self.send_file(self.board.backdrop()[0])
        m = re.fullmatch(r"/(shots|fonts|images)/(\d{1,6})", path)
        if m:  # only files the data lists, by number
            items = (self.board.data() or {}).get(m[1], [])
            i = int(m[2])
            return self.send_file(self.board.find(items[i].get("file")) if i < len(items) else None)
        self.send(404, {"error": "Nothing here."})

    def post(self, path):
        if self.headers.get_content_type() != "application/json":
            return self.send(415, {"error": "Send JSON."})
        length = int(self.headers.get("Content-Length") or 0)
        if not 0 <= length <= MAX_BODY:
            return self.send(413, {"error": "That is too much to send at once."})
        body = json.loads(self.rfile.read(length) or b"{}")
        if not isinstance(body, dict):
            return self.send(400, {"error": "Send one JSON object."})
        if path == "/api/patch":
            self.board.patch(body)
            return self.send(200, {"stamp": self.board.stamp()})
        if path == "/api/submit":
            return self.send(200, {"round": self.board.submit(body.get("note"))})
        if path == "/api/withdraw":
            self.board.withdraw()
            return self.send(200, {"ok": True})
        self.send(404, {"error": "Nothing here."})


def serve(board, port):
    try:
        board.build()
    except Stop as e:
        if board.data() is None:
            raise
        print(f"{e}\n\nShowing the board as it was last built.")
    handler = type("BoardHandler", (Handler,), {"board": board})
    try:
        server = ThreadingHTTPServer(("127.0.0.1", port), handler)
    except OSError as e:
        raise Stop(f"Port {port} is not free ({e}). Try --port {port + 1}.")
    print(f"\nThe board is at http://localhost:{port}   (Control-C to stop)", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


# ---------- the command line ----------

COMMANDS = ("init", "build", "serve", "show", "close", "shoot")


def pairs(items, flag):
    out = {}
    for s in items:
        k, _, v = s.partition("=")
        if not k.strip() or not v.strip():
            raise Stop(f"{flag} needs the form 'ID=text'.")
        out[k.strip()] = v.strip()
    return out


def arguments():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter,
                                 usage=argparse.SUPPRESS)
    ap.add_argument("command", choices=COMMANDS)
    ap.add_argument("round", nargs="?", type=int)
    ap.add_argument("--project", default=".")
    ap.add_argument("--board")
    ap.add_argument("--port", type=int, default=4870)
    ap.add_argument("--skip", action="append", default=[])
    ap.add_argument("--reply", action="append", default=[])
    return ap.parse_args()


def do(a):
    b = Board(a.project, a.board)
    if a.command in ("show", "close") and a.round is None:
        raise Stop(f"Say which round: panelboard.py {a.command} 1")
    if a.command == "serve":
        serve(b, a.port)
    elif a.command == "show":
        b.show(a.round)
    elif a.command == "close":
        b.close(a.round, pairs(a.skip, "--skip"), pairs(a.reply, "--reply"))
    else:
        {"init": b.init, "build": b.build, "shoot": b.shoot}[a.command]()


def main():
    a = arguments()
    try:
        do(a)
    except Stop as e:
        sys.exit(str(e))
    except Exception as e:
        sys.exit(f"Panelboard stopped unexpectedly: {type(e).__name__}: {e}\n"
                 "If this follows a change to the project's reader (`reader` in panelboard.json), check what it prints "
                 "against SCHEMA.md.")


if __name__ == "__main__":
    main()

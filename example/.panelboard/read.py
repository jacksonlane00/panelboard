"""Prints the variables in theme.css as Panelboard's JSON. SCHEMA.md says what each field is."""
import json
import pathlib
import re

HERE = pathlib.Path(__file__).parent
THEME = "theme.css"
KINDS = {  # by what each variable is for
    "paper": "colour", "ink": "colour", "accent": "colour", "button-fill": "colour", "heading": "font-family",
    "text": "type-size", "weight": "font-weight", "space": "spacing", "size": "size", "corner": "corner",
    "stroke": "stroke-width", "opacity": "opacity", "shadow": "shadow", "duration": "duration", "ease": "easing",
}

variables = []
for number, line in enumerate((HERE.parent / THEME).read_text().splitlines(), 1):
    m = re.match(r"\s*(--([\w-]+)):\s*(.+);", line)
    if not m:
        continue
    name, word, value = m.groups()
    kind = KINDS.get(word) or KINDS.get(word.split("-")[0]) or word.split("-")[0]
    v = {"name": name, "kind": kind, "source": f"{THEME}:{number}"}
    names = re.findall(r"var\((--[\w-]+)\)", value)
    if names and value == f"var({names[0]})":
        v["alias"] = names[0]
    elif names:  # an expression: its words, and a reference for each variable in it
        parts = re.split(r"var\((--[\w-]+)\)", value)
        v["from"] = [{"var": p} if i % 2 else p for i, p in enumerate(parts) if p]
        v.update(unit="px", raw=value)
    else:
        v["value"] = value
    variables.append(v)

print(json.dumps({"variables": variables, **json.loads((HERE / "parts.json").read_text())}))

"""Run from the Panelboard folder: python3 -m unittest discover tests"""
import contextlib
import io
import json
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from unittest import mock

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.dont_write_bytecode = True
import panelboard as pb  # noqa: E402

READER = "import pathlib; print(pathlib.Path('reader.json').read_text())"


class Values(unittest.TestCase):
    def test_colour(self):
        cases = {"#fff": (255, 255, 255, 1), "#11223380": (17, 34, 51, .502), "rgb(1 2 3 / 50%)": (1, 2, 3, .5),
                 "rgba(1, 2, 3, .25)": (1, 2, 3, .25), "hsl(120 100% 50%)": (0, 255, 0, 1),
                 "oklch(1 0 0)": (255, 255, 255, 1), "transparent": (0, 0, 0, 0)}
        for text, want in cases.items():
            self.assertEqual(pb.colour(text), want, text)
        for text in ("tomato", "rgb(1)", "#12345", "var(--x)", "", None, 3, "rgb(a b c)"):
            self.assertIsNone(pb.colour(text), text)

    def test_colour_round_trip(self):
        for text in ("#0f5fbe", "rgba(33, 29, 23, 0.06)"):
            self.assertEqual(pb.colour_text(pb.colour(text)), text)

    def test_shadow(self):
        text = "0 1px 2px rgb(0 0 0 / 0.08), inset 0 .5rem 8px -2px #fff"
        want = "0px 1px 2px 0px rgba(0, 0, 0, 0.08), inset 0px 8px 8px -2px rgba(255, 255, 255, 1)"
        self.assertEqual(pb.shadow_text(pb.shadow(text)), want)
        self.assertEqual(pb.shadow_text(pb.shadow(want)), want)
        for text in ("none", "0 1px", "1px 1px 1px 1px 1px #000", "0 0 var(--x) #000", "", None):
            self.assertIsNone(pb.shadow(text), text)

    def test_easing(self):
        self.assertEqual(pb.easing("ease-in"), [.42, 0, 1, 1])
        self.assertEqual(pb.easing("cubic-bezier(.2, 1, .3, 1)"), [.2, 1, .3, 1])
        for value in ("steps(3)", "cubic-bezier(1, 2)", [1, 2], 4, "cubic-bezier(a, b, c, d)"):
            self.assertIsNone(pb.easing(value), value)

    def test_number(self):
        self.assertEqual(pb.number("corner", "0.25rem", ""), (.25, "rem"))
        self.assertEqual(pb.number("font-weight", "bold", ""), (700, ""))
        for value in (True, "1 2", "clamp(1px, 2vw, 3px)", None, float("nan"), float("inf")):
            self.assertIsNone(pb.number("size", value, ""), value)

    def test_same(self):
        yes = [("corner", .625, .6252), ("colour", "#106dd9", "rgb(16 109 217)"), ("colour", "#000000", "#010101"),
               ("shadow", "0 1px 2px #000", "0px 1px 2px 0px rgba(0, 0, 0, 1)"), ("easing", "ease", [.25, .1, .25, 1]),
               ("font-family", "'A B', serif", '"A B",serif'), ("size", "clamp(1rem, 2vw)", "clamp(1rem,2vw)"),
               ("corner", None, None)]
        no = [("corner", 4, 5), ("colour", "#000000", "#050505"), ("size", "clamp(1rem)", 3), ("corner", None, 0),
              ("shadow", "0 1px 2px #000", "inset 0 1px 2px #000"), ("easing", "ease", "linear")]
        for kind, a, b in yes:
            self.assertTrue(pb.same(kind, a, b), (kind, a, b))
        for kind, a, b in no:
            self.assertFalse(pb.same(kind, a, b), (kind, a, b))


EXPRESSIONS = [  # text, unit, answer
    ("1 + 2 * 3", "", 7), ("( 1 + 2 ) * 3", "", 9), ("max( 0 , 8 - 12 )", "", 0),
    ("calc( (0.5) - 0.25rem )", "rem", .25),
    ("- 4 + 10", "", 6), ("min( 3 , 2 , 1 )", "", 1), ("(50) / 2%", "%", 25), ("10 - 4 - 3", "", 3),
    ("12 / 3 / 2", "", 2), ("max(0px, calc( (12) - (12) / 2))", "px", 6),
]


class Expressions(unittest.TestCase):
    def work_out(self, text, unit):
        return pb.work_out([text], {}, unit)

    def test_answers(self):
        for text, unit, want in EXPRESSIONS:
            self.assertEqual(self.work_out(text, unit), want, text)

    def test_refuses_everything_else(self):
        for text in ("__import__('os')", "abs(-1)", "2 ** 9", "1 if 1 else 2", "a", "1px + 1em", "1 / 0", "",
                     "(" * 500, "max(x for x in [1])", "9" * 400 + " * 9e999"):
            self.assertIsNone(self.work_out(text, "px"), text[:40])

    def test_uses_variables_in_one_unit(self):
        by_id = {"a": {"value": 16, "unit": "px"}, "b": {"value": 1, "unit": "rem"}, "c": {"value": "auto", "unit": ""}}
        self.assertEqual(pb.work_out([{"var": "a"}, "- 4px"], by_id, "px"), 12)
        self.assertIsNone(pb.work_out([{"var": "a"}, "-", {"var": "b"}], by_id, "px"))
        self.assertIsNone(pb.work_out([{"var": "c"}, "* 2"], by_id, "px"))

    @unittest.skipUnless(shutil.which("node"), "node is not installed")
    def test_page_gives_the_same_answers(self):
        js = (ROOT / "board.js").read_text("utf-8")
        source = re.search(r"^function calculate\(.*?^}$", js, re.S | re.M)[0]
        script = f"const round4 = (x) => Math.round(x * 1e4) / 1e4;\n{source}\n"
        script += f"console.log(JSON.stringify({json.dumps(EXPRESSIONS)}.map(([t, u]) => calculate(t, u))))"
        out = subprocess.run(["node", "-e", script], capture_output=True, text=True, check=True).stdout
        self.assertEqual(json.loads(out), [want for _, _, want in EXPRESSIONS])


class Contracts(unittest.TestCase):
    def test_page_and_server_have_the_same_kinds(self):
        js = (ROOT / "board.js").read_text("utf-8")
        block = re.search(r"^const KINDS = bare\(\{\n(.*?)^\}\);", js, re.S | re.M)[1]
        self.assertEqual({name.strip("'") for name in re.findall(r"^  ([\w'-]+): \{", block, re.M)}, pb.KINDS)

    def test_documents_name_real_commands(self):
        for doc in ROOT.glob("*.md"):
            for word in re.findall(r"panelboard\.py (\w+)", doc.read_text("utf-8")):
                self.assertIn(word, pb.COMMANDS, doc.name)

    def test_example_ignores_what_init_would(self):
        self.assertEqual((ROOT / "example/.panelboard/.gitignore").read_text("utf-8"), pb.IGNORE)


class ProjectCase(unittest.TestCase):
    """A throwaway project whose reader prints reader.json."""

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.project = pathlib.Path(folder.name).resolve() / "project"
        self.project.mkdir()
        self.board = pb.Board(self.project)
        config = {"panelboard": 1, "title": "Test", "reader": [sys.executable, "-c", READER], "backdrop": "gradient"}
        pb.dump(self.board.path("panelboard.json"), config)
        self.reader(variables=[{"name": "corner", "kind": "corner", "value": "8px", "source": "a:1"},
                               {"name": "ink", "kind": "colour", "value": "#111", "source": "a:2"},
                               {"name": "fluid", "kind": "type-size", "value": "clamp(1rem, 2vw)", "source": "a:3"}])

    def reader(self, **data):
        (self.project / "reader.json").write_text(json.dumps(data), "utf-8")

    def quietly(self, fn, *args):
        with contextlib.redirect_stdout(io.StringIO()) as out:
            fn(*args)
        return out.getvalue()

    def build(self):
        return self.quietly(self.board.build)

    def submitted(self, changes, notes=None):
        self.build()
        self.board.patch({"changes": changes, "notes": notes or {}})
        return self.board.submit("")

    def set_corner(self, value):
        data = json.loads((self.project / "reader.json").read_text("utf-8"))
        data["variables"][0]["value"] = value
        self.reader(**data)


class Reader(ProjectCase):
    def refuse(self, word="", **data):
        self.reader(**data)
        with self.assertRaises(pb.Stop, msg=str(data)) as caught:
            self.board.read()
        self.assertIn(word, str(caught.exception))

    def test_malformed_output_is_a_message(self):
        v = {"name": "a", "kind": "corner", "value": 1, "source": "a:1"}
        for bad in ({"variables": None}, {"variables": {}}, {"variables": [3]}, {"variables": [{"name": "a"}]},
                    {"variables": [{**v, "kind": ["corner"]}]}, {"variables": [{**v, "from": ["8"]}]},
                    {"variables": [{**v, "from": "8"}]}, {"variables": [{**v, "from": [{"var": ["a"]}, 3]}]},
                    {"variables": [{**v, "unit": 3}]}, {"variables": [{**v, "min": "x"}]}, {"variables": [v, v]},
                    {"variables": [{**v, "alias": ["b"], "value": None}]}, {"variables": [{**v, "alias": "none"}]},
                    {"variables": [v], "elements": {}}, {"variables": [v], "elements": ["Button"]},
                    {"variables": [v], "elements": [{"style": "color: red"}]},
                    {"variables": [v], "elements": [{"style": {"color": None}}]},
                    {"variables": [v], "elements": [{"style": {"color": {"var": "none"}}}]},
                    {"variables": [v], "elements": [{"children": "x"}]},
                    {"variables": [v], "elements": [{"children": [1]}]},
                    {"variables": [v], "elements": [{"text": ["x"]}]}, {"variables": [v], "shots": "x"},
                    {"variables": [v], "shots": [{"tier": "final", "file": 3}]},
                    {"variables": [v], "shots": [{"tier": ["final"], "file": "a.png"}]},
                    {"variables": [v], "shots": [{"tier": "final", "file": "a.png", "scale": 0}]},
                    {"variables": [v], "fonts": ["Inter"]}, {"variables": [v], "fonts": [{"family": "A", "file": 1}]},
                    {"variables": [v], "labels": ["x"]}, {"variables": [v], "labels": {"kinds": {"corner": 3}}}):
            self.refuse(**bad)

    def test_null_lists_are_empty_lists(self):
        self.reader(variables=[], elements=None, shots=None, fonts=None, labels=None)
        data, _ = self.board.read()
        self.assertEqual((data["elements"], data["shots"], data["fonts"]), ([], [], []))

    def test_output_that_is_not_json(self):
        for text in ("hello", "", "[1", '{"variables": [{"name": "a", "kind": "corner", "value": NaN}]}', "[]", "3"):
            (self.project / "reader.json").write_text(text, "utf-8")
            with self.assertRaises(pb.Stop, msg=text):
                self.board.read()

    def test_odd_values_are_plain_text(self):
        odd = [True, {"a": 1}, [1, 2], "var(--x)", 1e400]
        self.reader(variables=[{"name": f"v{i}", "kind": "corner", "value": x} for i, x in enumerate(odd[:4])])
        data, _ = self.board.read()
        self.assertTrue(all(v["plain"] for v in data["variables"]))

    def test_one_offs_are_marked(self):
        v = {"kind": "corner", "value": 1, "source": "a:1"}
        self.refuse("local", variables=[{**v, "name": "a", "local": "yes"}])
        self.reader(variables=[{**v, "name": "a", "local": True}, {**v, "name": "b"}])
        self.assertEqual([x.get("local", False) for x in self.board.read()[0]["variables"]], [True, False])

    def test_the_written_board_names_and_places_variables(self):
        v = {"kind": "corner", "value": 1, "source": "a:1"}
        variables = [{**v, "name": "a"}, {**v, "name": "b"}, {"kind": "colour", "name": "ink", "value": "#102030"}]
        board = {"accent": "ink", "tiers": {"variables": {"title": "Foundations"}}, "sections": [
            {"title": "Corner", "rule": "One corner.", "cards": [
                {"var": "a", "label": "Shell", "what": "Outside."}, {"note": "Capsule", "what": "Half its height."},
                {"image": "none.svg", "on": "ink"}]}]}
        self.reader(variables=variables, board=board)
        data, warnings = self.board.read()
        a, b, _ = data["variables"]
        self.assertEqual((a["label"], a["what"], a["placed"], b.get("placed")), ("Shell", "Outside.", True, None))
        self.assertEqual((data["board"]["accent"], data["board"]["sections"][0]["cards"][2]["image"]), ("#102030", 0))
        self.assertTrue(any("none.svg" in w for w in warnings))
        for bad in ({"sections": "x"}, {"sections": [{"cards": []}]}, {"sections": [{"title": "T", "cards": [{}]}]},
                    {"sections": [{"title": "T", "cards": [{"var": "missing"}]}]}, {"accent": "a", "sections": []},
                    {"sections": [{"title": "T", "cards": [{"var": "a"}, {"var": "a"}]}]},
                    {"sections": [{"title": "T", "tier": "final", "cards": []}]}, ["x"]):
            self.refuse(variables=variables, board=bad)

    def test_the_board_file_wins_and_a_crowded_board_is_mentioned(self):
        v = {"kind": "corner", "value": 1, "source": "a:1"}
        many = [{**v, "name": f"v{i}"} for i in range(pb.SECTION + 5)]
        self.reader(variables=many)
        self.assertTrue(any("no board file" in w for w in self.board.read()[1]))
        cards = [{"var": x["name"]} for x in many]
        (self.board.dir / "board.json").write_text(json.dumps({"sections": [{"title": "All", "cards": cards}]}), "utf-8")
        data, warnings = self.board.read()
        self.assertTrue(all(x["placed"] for x in data["variables"]))
        self.assertTrue(any("'All' has" in w for w in warnings) and not any("no board file" in w for w in warnings))

    def test_circles(self):
        self.refuse("circle", variables=[{"name": "a", "kind": "corner", "alias": "b"},
                                         {"name": "b", "kind": "corner", "alias": "a"}])
        self.refuse("circle", variables=[{"name": "a", "kind": "corner", "from": [{"var": "b"}]},
                                         {"name": "b", "kind": "corner", "from": [{"var": "a"}]}])

    def test_derived_values_follow(self):
        self.reader(variables=[
            {"name": "inside", "kind": "corner", "unit": "px",
             "from": ["max(0,", {"var": "outer"}, "-", {"var": "gap"}, ")"]},
            {"name": "outer", "kind": "corner", "value": "16px"}, {"name": "gap", "kind": "spacing", "alias": "space"},
            {"name": "space", "kind": "spacing", "value": "6px"},
            {"name": "said", "kind": "corner", "unit": "px", "value": 3, "from": [{"var": "outer"}, "* 2"]}])
        data, warnings = self.board.read()
        by_name = {v["name"]: v for v in data["variables"]}
        self.assertEqual((by_name["inside"]["value"], by_name["inside"]["live"]), (10, True))
        self.assertEqual((by_name["said"]["value"], by_name["said"]["live"]), (3, False))
        self.assertTrue(any("comes to 32" in w for w in warnings))

    def test_unexpected_errors_are_a_message(self):
        with mock.patch.object(sys, "argv", ["panelboard.py", "build", "--project", str(self.project)]), \
                mock.patch.object(pb.Board, "build", side_effect=RuntimeError("odd")), \
                self.assertRaises(SystemExit) as caught:
            pb.main()
        self.assertIn("reader", str(caught.exception))


class Paths(ProjectCase):
    def test_only_files_inside_the_project(self):
        (self.project.parent / "secret").write_text("x")
        (self.project / "inside.png").write_text("x")
        (self.project / "link.png").symlink_to(self.project.parent / "secret")
        self.assertTrue(self.board.find("inside.png"))
        outside = ["../secret", str(self.project.parent / "secret"), "link.png", "/etc/hosts", "..", "",
                   None, 3, ["a"], "a\0b"]
        for name in outside:
            self.assertIsNone(self.board.find(name), name)

    def test_backdrop_outside_the_project_is_not_used(self):
        config = self.board.config()
        pb.dump(self.board.path("panelboard.json"), {**config, "backdrop": "/etc/hosts"})
        self.assertEqual(self.board.backdrop()[1], "photo")


class Rounds(ProjectCase):
    def test_submit_keeps_notes_marked_done(self):
        notes = {"n1": {"text": "open", "item": "canvas"}, "n2": {"text": "old", "item": "canvas", "done": True}}
        n = self.submitted({"corner": 10}, notes)
        self.assertEqual(self.board.draft(), {"changes": {}, "notes": {"n2": notes["n2"]}})
        self.assertEqual([t["id"] for t in self.board.pending()["notes"]], ["n1"])
        self.board.withdraw()
        self.assertEqual(self.board.draft(), {"changes": {"corner": 10}, "notes": notes})
        self.assertFalse(self.board.round_path(n).exists())

    def test_nothing_to_submit(self):
        self.build()
        self.board.patch({"notes": {"n": {"text": "x", "done": True}}, "changes": {"corner": 8}})
        with self.assertRaises(pb.Stop):
            self.board.submit("")
        self.assertIn("n", self.board.draft()["notes"])

    def test_close_refuses_until_the_code_matches(self):
        n = self.submitted({"corner": 10})
        with self.assertRaises(pb.Stop) as caught:
            self.board.close(n, {}, {})
        self.assertIn("not applied yet", str(caught.exception))
        self.assertEqual(self.board.ledger(), [])
        self.set_corner("10px")
        self.quietly(self.board.close, n, {}, {})
        want = [{"id": "corner", "kind": "corner", "was": 8, "now": 10, "unit": "px"}]
        self.assertEqual(self.board.ledger()[0]["changes"], want)
        self.assertIsNone(self.board.pending())

    def test_close_twice_records_once(self):
        n = self.submitted({"corner": 10})
        self.set_corner("10px")
        kept = self.board.round_path(n).read_text()
        self.quietly(self.board.close, n, {}, {})
        self.board.round_path(n).write_text(kept)  # as if the first close had been interrupted before removing it
        self.assertIsNone(self.board.pending())
        with self.assertRaises(pb.Stop) as caught:
            self.board.close(n, {}, {})
        self.assertIn("already in the ledger", str(caught.exception))
        self.assertEqual(len(self.board.ledger()), 1)
        self.assertFalse(self.board.round_path(n).exists())

    def test_close_records_skips_replies_and_what_was_not_asked_for(self):
        n = self.submitted({"corner": 10, "ink": "#222222"}, {"n1": {"text": "why?", "item": "canvas"}})
        data = json.loads((self.project / "reader.json").read_text())
        data["variables"][0]["value"] = "0.5rem"
        data["variables"].append({"name": "new", "kind": "size", "value": 4, "source": "a:4"})
        self.reader(**data)
        with self.assertRaises(pb.Stop):
            self.board.close(n, {"none": "x"}, {})
        self.quietly(self.board.close, n, {"corner": "no", "ink": "no"}, {"n1": "because"})
        entry = self.board.ledger()[0]
        self.assertEqual(entry["notes"][0]["reply"], "because")
        self.assertEqual([s["id"] for s in entry["skipped"]], ["corner", "ink"])
        self.assertEqual(entry["changes"][0]["unitWas"], "px")
        new = {"id": "new", "kind": "size", "was": None, "now": 4, "unit": "", "asked": False}
        self.assertEqual(entry["changes"][1], new)

    def test_show_leaves_out_what_only_the_page_needs(self):
        note = {"text": "x", "item": "canvas", "x": 1, "fx": 0, "pen": "#111", "at": "2026"}
        n = self.submitted({"corner": 10}, {"n1": note})
        printed = json.loads(self.quietly(self.board.show, n))
        self.assertEqual(printed["notes"], [{"text": "x", "item": "canvas", "id": "n1"}])

    def test_pictures_before_the_round_are_kept(self):
        with self.assertRaises(pb.Stop) as caught:
            self.board.shoot()
        self.assertIn("`shoot`", str(caught.exception))
        picture, kept = self.board.path("shots") / "a.png", self.board.path("cache") / "before" / "a.png"
        self.assertFalse(kept.exists())
        pb.write(picture, "first")
        config = self.board.config()
        pb.dump(self.board.path("panelboard.json"), {**config, "shoot": "printf second > .panelboard/shots/a.png"})
        for _ in range(2):
            self.quietly(self.board.shoot)
        self.assertEqual((picture.read_text(), kept.read_text()), ("second", "first"))


@unittest.skipUnless(shutil.which("git"), "git is not installed")
class Git(ProjectCase):
    def git(self, *args, cwd=None):
        who = ["-c", "user.name=Test", "-c", "user.email=test@example.com"]
        subprocess.run(["git", *who, *args], cwd=cwd or self.project, check=True, capture_output=True)

    def test_a_commit_is_noticed_also_in_a_worktree(self):
        self.git("init")
        self.git("commit", "--allow-empty", "-m", "first")
        tree = self.project.parent / "tree"
        self.git("worktree", "add", str(tree))
        for folder in (self.project, tree):
            board = pb.Board(folder)
            before = board.stamp()
            self.git("commit", "--allow-empty", "-m", "Round\n\nPanelboard-Round: 3", cwd=folder)
            self.assertNotEqual(board.stamp(), before)
            self.assertIn(3, board.commits())


class Server(ProjectCase):
    def setUp(self):
        super().setUp()
        self.build()
        handler = type("TestHandler", (pb.Handler,), {"board": self.board})
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def ask(self, path, body=None, **headers):
        url = f"http://127.0.0.1:{self.server.server_port}{path}"
        request = urllib.request.Request(url, data=body, headers=headers)
        try:
            with urllib.request.urlopen(request) as answer:
                return answer.status, answer.headers, answer.read()
        except urllib.error.HTTPError as e:
            with e:
                return e.code, e.headers, e.read()

    def test_page_and_policy(self):
        for path, kind in (("/", "text/html"), ("/board.css", "text/css"), ("/board.js", "text/javascript")):
            status, headers, _ = self.ask(path)
            self.assertEqual((status, headers.get_content_type()), (200, kind))
            self.assertIn("default-src 'none'", headers["Content-Security-Policy"])
        self.assertEqual(self.ask("/panelboard.py")[0], 404)
        self.assertEqual(self.ask("/../panelboard.py")[0], 404)

    def test_only_its_own_page(self):
        self.assertEqual(self.ask("/api/state", Host="example.com")[0], 403)
        self.assertEqual(self.ask("/api/state", Origin="http://example.com")[0], 403)

    def test_post_needs_json(self):
        for kind in ("text/plain", "text/plain; application/json", "application/jsonx"):
            self.assertEqual(self.ask("/api/patch", b"{}", **{"Content-Type": kind})[0], 415, kind)
        self.assertEqual(self.ask("/api/patch", b"{}", **{"Content-Type": "application/json; charset=utf-8"})[0], 200)
        self.assertEqual(self.ask("/api/patch", b"[]", **{"Content-Type": "application/json"})[0], 400)
        self.assertEqual(self.ask("/api/patch", b'{"notes": []}', **{"Content-Type": "application/json"})[0], 200)
        self.assertEqual(self.ask("/api/patch", b'{"notes": [1]}', **{"Content-Type": "application/json"})[0], 409)

    def test_pictures_outside_the_project_are_not_served(self):
        data = self.board.data()
        data["shots"] = [{"file": "/etc/hosts"}, {"file": "../../etc/hosts"}, {}]
        pb.dump(self.board.path("data.json"), data)
        for i in range(4):
            self.assertEqual(self.ask(f"/shots/{i}")[0], 404)


class Example(unittest.TestCase):
    def test_a_full_round_on_the_example(self):
        with tempfile.TemporaryDirectory() as folder:
            project = pathlib.Path(folder) / "example"
            shutil.copytree(ROOT / "example", project, ignore=shutil.ignore_patterns("data.json", "cache", "rounds"))
            board = pb.Board(project)
            with contextlib.redirect_stdout(io.StringIO()):
                board.build()
                self.assertEqual({v["kind"] for v in board.data()["variables"]} - {"layer"}, pb.KINDS)
                board.patch({"changes": {"--corner": 16, "--accent": "#1f5f4e"}})
                n = board.submit("")
                with self.assertRaises(pb.Stop):
                    board.close(n, {}, {})
                theme = project / "theme.css"
                theme.write_text(theme.read_text().replace("12px;\n  --corner-inside", "16px;\n  --corner-inside")
                                 .replace("#2f6f5e", "#1f5f4e"))
                board.close(n, {}, {})
            self.assertEqual(sorted(c["id"] for c in board.ledger()[0]["changes"]), ["--accent", "--corner"])
            inside = next(v for v in board.data()["variables"] if v["id"] == "--corner-inside")
            self.assertEqual((inside["value"], inside["live"]), (10, True))


if __name__ == "__main__":
    unittest.main()

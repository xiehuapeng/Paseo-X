import json
import platform
import tempfile
import unittest
from pathlib import Path

from profiles import load, validate


class Profiles(unittest.TestCase):
    def setUp(self):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.home = Path(t.name)
        (self.home/"server-id").write_text("self")

    def test_local(self):
        self.assertEqual(load(self.home)["peers"], [])

    def test_upgrade(self):
        side = self.home/"sidebar"
        (side/"server").mkdir(parents=True)
        (side/"shared").mkdir()
        (side/"server/manage.ts").write_text(
            f'if (hostname() === "{platform.node()}" && hostId === "two") return "ssh://other";\n'
            'if (hostname() === "another" && hostId === "self") return "ssh://one";')
        (side/"shared/project-links.ts").write_text(
            'export const projectLinks = [{hostId:"two",projectId:"example",provider:"codex",name:"Demo"},];')
        data = load(self.home,side)
        self.assertEqual(data["peers"][0]["ssh"],"other")
        self.assertEqual(data["projects"][0]["name"],"Demo")
        (self.home/"server-id").write_text("stranger")
        with self.assertRaises(ValueError):
            load(self.home,side)

    def test_routes(self):
        data = load(self.home)
        data["peers"] = [dict(id=str(i),label="PC "+str(i),ssh="pc-"+str(i),share=False) for i in range(4)]
        validate(data,self.home)
        for change in [dict(id="self"),dict(label="pc 1"),dict(ssh="-invalid"),dict(id="3")]:
            with self.assertRaises(ValueError):
                validate(dict(data,peers=[*data["peers"][1:],dict(data["peers"][0],**change)]),self.home)

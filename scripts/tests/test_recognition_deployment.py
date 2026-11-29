import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "recognition"))
import update


def card(name, card_id, generated=False):
    row = dict(name=name, id=str(card_id), wikiURL=f"https://twst.wikiru.jp/?SSR/{name}")
    if generated:
        row["wikiGenerated"] = True
    return row


class RecognitionDeploymentTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        self.output = root / "recognition"
        self.output.mkdir()
        self.catalog = root / "chara.json"
        self.cache = root / "cache"
        self.original = [card("old", 241), card("rook_great_look", 537)]
        self.source_bytes = json.dumps(self.original, indent=2).encode()
        self.catalog.write_bytes(self.source_bytes)

    def release(self, rows, output=None):
        output = output or self.output
        output.mkdir(exist_ok=True)
        (output / "catalog.json").write_bytes(json.dumps(rows).encode())
        return {"catalog": {"path": "catalog.json"}}

    def deploy(self, reuse=False):
        update.prepare_deployment(self.output, self.cache, 0, reuse, self.catalog)

    def test_failed_refresh_preserves_current_catalog_and_dictionary(self):
        manifest = self.release([self.original[0]])
        old_release = (self.output / "catalog.json").read_bytes()

        def partial_refresh(output, cache, max_age, catalog):
            self.release([], output)
            catalog.write_text("[]")
            raise ValueError("Missing Wiki body")

        with patch.object(update, "build", side_effect=partial_refresh), patch.object(update, "previous_release", return_value=(manifest, {})):
            self.deploy()
        self.assertEqual(self.catalog.read_bytes(), self.source_bytes)
        self.assertEqual((self.output / "catalog.json").read_bytes(), old_release)

    def test_verified_recognition_only_card_retains_its_id(self):
        generated = card("wiki-only", 600, True)
        manifest = self.release([dict(self.original[0], outdated=True), generated, card("removed", 300)])
        with patch.object(update, "build", side_effect=ValueError("Missing Wiki body")), patch.object(update, "previous_release", return_value=(manifest, {})):
            self.deploy()
        self.assertEqual(json.loads(self.catalog.read_bytes()), self.original + [generated])

    def test_conflicting_recognition_only_id_fails_closed(self):
        manifest = self.release([card("wiki-only", 537, True)])
        with patch.object(update, "build", side_effect=ValueError("Missing Wiki body")), patch.object(update, "previous_release", return_value=(manifest, {})):
            with self.assertRaisesRegex(ValueError, "Conflicting published card identity"):
                self.deploy()
        self.assertEqual(self.catalog.read_bytes(), self.source_bytes)

    def test_first_run_without_verified_dictionary_preserves_catalog(self):
        with patch.object(update, "build", side_effect=ValueError("Missing Wiki body")):
            with self.assertRaisesRegex(ValueError, "Missing Wiki body"):
                self.deploy()
        self.assertEqual(self.catalog.read_bytes(), self.source_bytes)

    def test_verified_refresh_promotes_staged_data(self):
        generated = card("wiki-only", 600, True)
        manifest = self.release([self.original[0]])

        def refresh(output, cache, max_age, catalog):
            rows = self.original + [generated]
            self.release(rows, output)
            catalog.write_bytes(json.dumps(rows).encode())

        with patch.object(update, "build", side_effect=refresh), patch.object(update, "previous_release", return_value=(manifest, {})):
            self.deploy()
        self.assertEqual(json.loads(self.catalog.read_bytes()), self.original + [generated])
        self.assertEqual(json.loads((self.output / "catalog.json").read_bytes()), self.original + [generated])

    def test_non_scheduled_reuse_keeps_current_catalog_without_crawl(self):
        manifest = self.release([self.original[0]])
        with patch.object(update, "build") as crawl, patch.object(update, "previous_release", return_value=(manifest, {})):
            self.deploy(reuse=True)
        crawl.assert_not_called()
        self.assertEqual(self.catalog.read_bytes(), self.source_bytes)


if __name__ == "__main__":
    unittest.main()

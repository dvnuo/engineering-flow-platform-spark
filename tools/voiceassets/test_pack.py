"""Run with python -B -m unittest discover -s tools/voiceassets."""

import io
import json
from pathlib import Path
import tarfile
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import zipfile

import pack


class SpeechAssets(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.source = self.root / "input"
        self.source.mkdir()
        self.enterContext(patch.dict(pack.SOURCES))
        for key, (name, _, files) in pack.SOURCES.items():
            path = self.source / name
            if name.endswith(".tar.bz2"):
                prefix = name.removesuffix(".tar.bz2") + "/"
                with tarfile.open(path, "w:bz2") as tar:
                    for member in [*files, "encoder.onnx", "test_wavs/yue-1.wav", "test_wavs/../../../bad.wav"]:
                        entry = tarfile.TarInfo(prefix + member)
                        entry.size = 6
                        tar.addfile(entry, io.BytesIO(b"sample"))
            else:
                path.write_bytes(b"vad")
            pack.SOURCES[key] = name, pack.sha256(path), files

    def test_only_intended_files_are_packaged_and_samples_do_not_change_release(self):
        out = self.root / "release"
        pack.build(self.source, out, "1.0.0", False)
        self.assertFalse((self.source / "test_wavs").exists())
        second = self.root / "second"
        pack.build(self.source, second, "1.0.0", True)
        manifest = json.loads((out / "resources.json").read_bytes())
        self.assertEqual(manifest, json.loads((second / "resources.json").read_bytes()))
        self.assertEqual({r["id"] for r in manifest["files"]}, set(pack.SOURCES))
        for row in manifest["files"]:
            path = out / row["name"]
            self.assertEqual(row["size"], path.stat().st_size)
            self.assertEqual(row["sha256"], pack.sha256(path))
            with zipfile.ZipFile(path) as archive:
                self.assertCountEqual(archive.namelist(), pack.SOURCES[row["id"]][2])
        self.assertEqual(len(list(self.source.rglob("yue-1.wav"))), 2)
        self.assertFalse((self.root / "bad.wav").exists())

    def test_mismatch_preserves_the_previous_release_and_publishes_nothing(self):
        out = self.root / "release"
        pack.build(self.source, out, "1.0.0", False)
        first = pack.sha256(out / "resources.json")
        (self.source / pack.SOURCES["voice-paraformer"][0]).write_bytes(b"different")
        with self.assertRaisesRegex(ValueError, "already exists"):
            pack.build(self.source, out, "1.0.1", False)
        self.assertEqual(pack.sha256(out / "resources.json"), first)
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            pack.build(self.source, self.root / "second", "1.0.1", False)
        self.assertFalse((self.root / "second").exists())

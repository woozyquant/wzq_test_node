"""Run with ComfyUI's Python from the custom-node directory."""
import json
import sys
import tempfile
import unittest
import wave
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import av
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT.parents[1])]
from wzq.materials import WZQMaterials, ExecutionBlocker


class MaterialsTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        directory = patch("folder_paths.get_input_directory", return_value=temp.name)
        directory.start()
        self.addCleanup(directory.stop)
        self.node = WZQMaterials()
        Image.new("RGB", (30, 15), "red").save(self.root / "a.png")

    def test_validation(self):
        for data in ({"images":["../a.png"]}, {"images":["a.png"]*10},
                     {"images":["missing.jpg"]}, {"audio":["a.png"]},
                     {"sound":"false"}, {"video":["x.mp4"]*11}, []):
            self.assertIsInstance(self.node.VALIDATE_INPUTS(json.dumps(data)), str)
        self.assertIsInstance(self.node.collect()[1][0], ExecutionBlocker)

    def test_mixed(self):
        Image.new("RGB", (16, 16)).save(self.root / "b.jpg")
        with wave.open(str(self.root / "a.wav"), "wb") as wav:
            wav.setparams((1, 2, 16000, 0, "NONE", ""))
            wav.writeframes(bytes(64000))
        with av.open(str(self.root / "v.mp4"), "w") as container:
            stream = container.add_stream("mpeg4", rate=5)
            stream.width = stream.height = 32
            for _ in range(10):
                container.mux(stream.encode(av.VideoFrame.from_image(Image.new("RGB", (32, 32)))))
            container.mux(stream.encode())
        raw = json.dumps(dict(images=["b.jpg","a.png"], video=["v.mp4"], audio=["a.wav"], sound=False))
        self.assertIs(self.node.VALIDATE_INPUTS(raw), True)
        bundle, images, videos, audios = self.node.collect(raw)
        self.assertEqual([tuple(x.shape) for x in images], [(1,16,16,3), (1,15,30,3)])
        self.assertEqual(videos[0].get_dimensions(), (32,32))
        self.assertEqual(audios[0]["sample_rate"], 16000)
        self.assertEqual(tuple(audios[0]["waveform"].shape), (1,1,32000))
        loader = SimpleNamespace(collect=lambda files: (SimpleNamespace(first=None, references=files),))
        registry = {"WFMAGI2ReferenceInputs": lambda: loader}
        with patch.dict(sys.modules, {"nodes": SimpleNamespace(NODE_CLASS_MAPPINGS=registry)}):
            self.assertIsNone(bundle.first)
            self.assertEqual(bundle.references, raw)
        before = self.node.IS_CHANGED(raw)
        Image.new("RGB", (100, 100)).save(self.root / "a.png")
        self.assertNotEqual(before, self.node.IS_CHANGED(raw))

    def test_independent_crops_and_magi_cleanup(self):
        original = (self.root / "a.png").read_bytes()
        raw = json.dumps({"images":["a.png", "a.png"], "crops":[[2, 3, 10, 8], None]})
        bundle, images, *_ = self.node.collect(raw)
        self.assertEqual([tuple(x.shape) for x in images], [(1,8,10,3), (1,15,30,3)])

        def collect(files):
            data = json.loads(files)
            self.assertNotIn("crops", data)
            self.assertEqual(data["images"][1], "a.png")
            with Image.open(self.root / data["images"][0]) as img:
                self.assertEqual(img.size, (10,8))
            return (SimpleNamespace(references="ok"),)

        registry = {"WFMAGI2ReferenceInputs": lambda: SimpleNamespace(collect=collect)}
        with patch.dict(sys.modules, {"nodes": SimpleNamespace(NODE_CLASS_MAPPINGS=registry)}):
            self.assertEqual(bundle.references, "ok")
        self.assertEqual(list(self.root.iterdir()), [self.root / "a.png"])
        self.assertEqual((self.root / "a.png").read_bytes(), original)


if __name__ == "__main__":
    unittest.main()

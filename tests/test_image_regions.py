import asyncio
import io
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
with patch.dict(sys.modules, {
    "server": types.SimpleNamespace(PromptServer=object),
    "node_helpers": types.SimpleNamespace(pillow=lambda f, p: f(p)),
    "folder_paths": types.SimpleNamespace(),
    "comfy_execution.graph": types.SimpleNamespace(ExecutionBlocker=object),
}):
    from wzq import image_loader as loader


class ImageRegionTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        path = Path(temp.name) / "a.png"
        img = Image.new("RGB", (100, 80))
        img.paste("red", (5, 7, 25, 37))
        img.save(path)
        loader._annotated_path = lambda name: str(path)
        loader._thumb_cache = lambda: temp.name

    def test_outputs(self):
        run = loader.WZQImageLoader().load_images
        data = '{"a":[5,7,20,30]}'
        images, selected, mask = run("b\na", 1, False, crop_data=data)
        self.assertEqual(selected.shape, (1, 30, 20, 3))
        self.assertEqual(mask.shape, (30, 20))
        self.assertEqual(selected[..., 0].min(), 1)
        self.assertEqual(images[0].shape, (1, 80, 100, 3))
        single = run("a", 0, False, upload_mode="replace", crop_data=data)
        self.assertEqual(single[1].shape, (1, 80, 100, 3))
        self.assertEqual(run("a\nb", 0, True, crop_data=data)[0][0].shape, (2, 80, 100, 3))

    def test_thumbnails_and_full_preview(self):
        for query, size in [
            ({}, (100, 80)),
            ({"crop": "5,7,20,30"}, (20, 30)),
            ({"crop": "5,7,20,30", "full": "1"}, (100, 80)),
            ({"crop": "-1,1,20,30"}, (100, 80)),
        ]:
            req = types.SimpleNamespace(rel_url=types.SimpleNamespace(query=query), headers={})
            res = asyncio.run(loader.wzq_image_loader_thumb(req))
            self.assertEqual(Image.open(io.BytesIO(res.body)).size, size)


if __name__ == "__main__":
    unittest.main()

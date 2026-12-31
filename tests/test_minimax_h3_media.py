import importlib.util
import sys
import types
import unittest
from fractions import Fraction
from pathlib import Path
from unittest.mock import patch

import torch


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT.parents[1]))

from comfy_api.latest import VideoComponents, VideoFromComponents
from comfy_execution.validation import validate_node_input


PACKAGE = "wzq_h3_media_test"
package = types.ModuleType(PACKAGE)
package.__path__ = [str(ROOT)]
spec = importlib.util.spec_from_file_location(
    f"{PACKAGE}.wzq.minimax_h3_prompt", ROOT / "wzq" / "minimax_h3_prompt.py"
)
h3 = importlib.util.module_from_spec(spec)
with patch.dict(sys.modules, {PACKAGE: package}):
    spec.loader.exec_module(h3)


class MiniMaxH3MediaTests(unittest.TestCase):
    def setUp(self):
        self.input = h3.WZQMiniMaxH3MediaInput()
        self.output = h3.WZQMiniMaxH3MediaOutput()

    def unpack(self, **kwargs):
        bundle, = self.input.pack(**kwargs)
        return dict(zip(self.output.RETURN_NAMES, self.output.unpack(bundle)))

    def test_direct_material_lists(self):
        ports = self.output.INPUT_TYPES()
        self.assertFalse(ports["required"])
        self.assertTrue(self.output.INPUT_IS_LIST)
        self.assertEqual([v[0] for v in ports["optional"].values()],
                         [h3.MEDIA_TYPE, "IMAGE", "VIDEO", "AUDIO"])
        images = [torch.zeros(1, i + 1, 2, 3) for i in range(9)]
        audio = [{"waveform": torch.zeros(1, 1, i + 10), "sample_rate": 48000} for i in range(3)]
        videos = [VideoFromComponents(VideoComponents(
            images=torch.zeros(30, 2, 2, 3), frame_rate=Fraction(30), audio=audio[1]))]
        result = dict(zip(self.output.RETURN_NAMES, self.output.unpack(
            images=images, videos=videos, audios=audio)))
        for i, value in enumerate(images, 1):
            self.assertIs(result[f"ref_image_{i}"], value)
        for i, value in enumerate(audio, 1):
            self.assertIs(result[f"ref_audio_{i}"], value)
        self.assertIsNone(result["first_frame"])
        self.assertIsNone(result["hybrid_audio"])
        self.assertIs(result["ref_video_file_1"], videos[0])
        self.assertEqual(result["ref_video_1"].shape[0], 24)
        self.assertIs(result["ref_video_audio_1"], audio[1])
        self.assertIsNone(result["ref_video_2"])

    def test_media_out_chains_to_prompt_and_back(self):
        prompt = h3.WZQMiniMaxH3Prompt()
        self.assertEqual(self.output.RETURN_NAMES[0], "media_out")
        self.assertEqual(self.output.RETURN_TYPES[0], prompt.INPUT_TYPES()["optional"]["media_in"][0])
        image = torch.zeros(1, 2, 3, 3)
        video = VideoFromComponents(VideoComponents(images=image, frame_rate=Fraction(24)))
        audio = {"waveform":torch.zeros(1, 1, 100), "sample_rate":100}
        source, = self.input.pack(ref_audio_1=audio, ref_image_1=image + 1)
        source["items"][-1].update(trimStart=0.1, trimEnd=0.6)
        result = self.output.unpack([source], images=[image], videos=[video])
        self.assertEqual(len(result), len(self.output.RETURN_NAMES))
        kwargs = {k: v[1]["default"] for k, v in prompt.INPUT_TYPES()["required"].items()}
        kwargs.update(main_mode="all_reference", prompt="test", media_in=result[0])
        _, forwarded = prompt.final_prompt(**kwargs)
        unpacked = dict(zip(self.output.RETURN_NAMES, self.output.unpack([forwarded])))
        self.assertIs(unpacked["first_frame"], image)
        self.assertIs(unpacked["ref_image_1"], image)
        self.assertIs(unpacked["ref_video_file_1"], video)
        self.assertEqual(unpacked["ref_audio_1"]["waveform"].shape[-1], 50)
        self.assertEqual(source["items"][0]["value"].min().item(), 1)

    def test_direct_image_and_bundle_priority(self):
        image, old = torch.ones(1, 2, 2, 3), torch.zeros(1, 2, 2, 3)
        bundle, = self.input.pack(first_frame=old, ref_image_1=old, ref_image_2=old)
        result = dict(zip(self.output.RETURN_NAMES, self.output.unpack([bundle], images=[image])))
        self.assertIs(result["first_frame"], old)
        self.assertIs(result["ref_image_1"], image)
        self.assertIs(result["ref_image_2"], old)
        single = self.output.unpack(images=[image])
        self.assertIs(single[1], image)
        self.assertEqual([item["slot"] for item in single[0]["items"]], ["first_frame", "ref_image_1"])
        for key, count in (("images", 10), ("videos", 4), ("audios", 4)):
            with self.assertRaisesRegex(ValueError, "MiniMax H3"):
                self.output.unpack(**{key: [image] * count})

    def test_empty_branches_only_skipped_for_h3(self):
        links = {"images":["1", 1], "videos":["1", 2], "audios":["1", 3]}
        prompt = {
            "1": {"class_type":"WZQMaterials", "inputs":{"files":'{"images":["a.jpg"]}'}},
            "2": {"class_type":"WZQMiniMaxH3MediaOutput", "inputs":links.copy()},
            "3": {"class_type":"Other", "inputs":links.copy()},
        }
        h3.omit_empty_material_links({"prompt":prompt})
        self.assertEqual(prompt["2"]["inputs"], {"images":["1", 1]})
        self.assertEqual(prompt["3"]["inputs"], links)

    def test_reference_sockets_accept_vhs_frames_and_native_video(self):
        optional = self.input.INPUT_TYPES()["optional"]
        for index in range(1, 4):
            socket_type = optional[f"ref_video_{index}"][0]
            self.assertTrue(validate_node_input("IMAGE", socket_type))
            self.assertTrue(validate_node_input("VIDEO", socket_type))
            self.assertFalse(validate_node_input("LATENT", socket_type))
            self.assertEqual(optional[f"ref_video_info_{index}"][0], "VHS_VIDEOINFO")
            self.assertEqual(optional[f"ref_video_audio_{index}"][0], "AUDIO")

    def test_vhs_loaded_fps_preserves_duration_and_audio(self):
        frames = torch.arange(30, dtype=torch.float32).reshape(30, 1, 1, 1).expand(-1, 2, 2, 3)
        audio = {"waveform": torch.zeros(1, 2, 48000), "sample_rate": 48000}
        result = self.unpack(
            ref_video_1=frames,
            ref_video_info_1={"source_fps": 60.0, "loaded_fps": 30.0},
            ref_video_audio_1=audio,
        )
        self.assertEqual(result["ref_video_1"].shape[0], 24)
        self.assertEqual(result["ref_video_1"][0, 0, 0, 0].item(), 0)
        self.assertEqual(result["ref_video_1"][-1, 0, 0, 0].item(), 29)
        components = result["ref_video_file_1"].get_components()
        self.assertIs(components.images, frames)
        self.assertEqual(components.frame_rate, Fraction(30))
        self.assertIs(result["ref_video_audio_1"], audio)

    def test_frames_without_info_default_to_24fps(self):
        frames = torch.zeros(24, 2, 2, 3)
        result = self.unpack(ref_video_2=frames)
        self.assertIs(result["ref_video_2"], frames)
        self.assertEqual(result["ref_video_file_2"].get_components().frame_rate, Fraction(24))
        self.assertIsNone(result["ref_video_audio_2"])

    def test_each_video_uses_its_own_info_and_audio(self):
        inputs = {}
        for index, fps in enumerate((24.0, 30.0, 29.97), 1):
            inputs[f"ref_video_{index}"] = torch.zeros(30, 2, 2, 3)
            inputs[f"ref_video_info_{index}"] = {"loaded_fps": fps}
            inputs[f"ref_video_audio_{index}"] = {
                "waveform": torch.zeros(1, 1, index * 100), "sample_rate": 48000
            }
        result = self.unpack(**inputs)
        for index, fps in enumerate((24.0, 30.0, 29.97), 1):
            components = result[f"ref_video_file_{index}"].get_components()
            self.assertEqual(components.frame_rate, Fraction(str(fps)))
            self.assertIs(components.audio, inputs[f"ref_video_audio_{index}"])
            self.assertEqual(result[f"ref_video_{index}"].shape[0], round(30 * 24 / fps))

    def test_native_video_and_other_media_remain_compatible(self):
        frames = torch.zeros(24, 2, 2, 3)
        video = VideoFromComponents(VideoComponents(images=frames, frame_rate=Fraction(24)))
        audio = {"waveform": torch.zeros(1, 1, 100), "sample_rate": 48000}
        result = self.unpack(ref_video_1=video, first_frame=frames[:1], hybrid_audio=audio)
        self.assertIs(result["ref_video_file_1"], video)
        self.assertIs(result["ref_video_1"], frames)
        self.assertIs(result["hybrid_audio"], audio)
        self.assertTrue(torch.equal(result["first_frame"], frames[:1]))
        self.assertIsNone(result["ref_video_3"])

    def test_bundle_chaining_and_prompt_merge_keep_vhs_components(self):
        frames = torch.zeros(30, 2, 2, 3)
        bundle, = self.input.pack(ref_video_1=frames, ref_video_info_1={"loaded_fps": 30.0})
        bundle, = self.input.pack(media_in=bundle, ref_image_1=frames[:1])
        merged, values, state = h3._merge_media(bundle, {}, {"mode": "all_reference"})
        self.assertEqual(h3._reference_counts("all_reference", values, state)["videos"], 1)
        result = dict(zip(self.output.RETURN_NAMES, self.output.unpack(merged)))
        self.assertIs(result["ref_video_file_1"].get_components().images, frames)
        self.assertEqual(result["ref_video_1"].shape[0], 24)


if __name__ == "__main__":
    unittest.main()

"""Multi-file input with an optional bridge to WF-MAGI2."""
import json
import tempfile
from functools import cached_property
from pathlib import Path

import folder_paths
import numpy as np
import torch
from comfy_execution.graph import ExecutionBlocker
from PIL import Image, ImageOps

from . import categories
from .image_loader import _crop_image


FORMATS = {
    "images": (9, ".png .jpg .jpeg .webp .bmp .gif".split()),
    "video": (10, ".mp4 .webm .mov .mkv .avi .m4v".split()),
    "audio": (10, ".wav .mp3 .flac .m4a .ogg .opus .aac".split()),
}


def resolve_files(files):
    if not isinstance(files, str) or len(files) > 32768:
        raise ValueError("素材清单无效")
    data = json.loads(files)
    if (not isinstance(data, dict) or data.keys() - FORMATS.keys() - {"sound", "crops"}
            or not isinstance(data.get("sound", True), bool)):
        raise ValueError("素材清单格式错误")
    root = Path(folder_paths.get_input_directory()).resolve()
    groups = {}
    for key, (limit, extensions) in FORMATS.items():
        names = data.get(key, [])
        if key != "images" and isinstance(names, str):
            names = [names] if names else []
        if not isinstance(names, list) or len(names) > limit:
            raise ValueError(f"{key} 需为列表，最多 {limit} 个文件")
        groups[key] = []
        for name in names:
            if (not isinstance(name, str) or any(c in name for c in "\\:\0")
                    or set(name.split("/")) & {"", ".", ".."}
                    or Path(name).suffix.lower() not in extensions):
                raise ValueError(f"{key} 文件名或扩展名无效")
            path = (root / name).resolve()
            if not path.is_relative_to(root) or path.suffix.lower() not in extensions:
                raise ValueError("素材必须位于 ComfyUI 的 input 目录内")
            if not path.is_file():
                raise ValueError(f"找不到素材 {name}，请重新上传")
            groups[key].append(path)
    crops = data.get("crops", [None] * len(groups["images"]))
    if not isinstance(crops, list) or len(crops) != len(groups["images"]):
        raise ValueError("图片与选区数量不匹配")
    for rect in crops:
        if rect is not None and (not isinstance(rect, list) or len(rect) != 4
                                 or any(type(n) is not int for n in rect)):
            raise ValueError("图片选区格式错误")
    return groups, crops


class _MagiMaterials:
    """Defer MAGI-specific decoding until an encoder requests its fields."""

    def __init__(self, files):
        self.files = files

    @cached_property
    def bundle(self):
        from nodes import NODE_CLASS_MAPPINGS
        loader = NODE_CLASS_MAPPINGS.get("WFMAGI2ReferenceInputs")
        if loader is None:
            raise RuntimeError("使用 MAGI 素材包需要安装带「素材输入」的 WF-MAGI2")
        data = json.loads(self.files)
        crops = data.pop("crops", None)
        if crops is None:
            return loader().collect(self.files)[0]
        # MAGI only accepts input-relative filenames. Keep cropped PNGs just
        # for the duration of its synchronous decode, never edit the originals.
        groups, _ = resolve_files(self.files)
        root = Path(folder_paths.get_input_directory()).resolve()
        with tempfile.TemporaryDirectory(dir=root, prefix="wzq_crop_") as directory:
            for index, rect in enumerate(crops):
                if rect is None:
                    continue
                target = Path(directory) / f"{index}.png"
                read_image(groups["images"][index], rect).save(target)
                data["images"][index] = target.relative_to(root).as_posix()
            return loader().collect(json.dumps(data, ensure_ascii=False))[0]

    @property
    def first(self):
        return self.bundle.first

    @property
    def references(self):
        return self.bundle.references


def read_image(path, rect=None):
    with Image.open(path) as image:
        return _crop_image(ImageOps.exif_transpose(image), rect).convert("RGB")


class WZQMaterials:
    CATEGORY = categories.LOADERS
    FUNCTION = "collect"
    RETURN_TYPES = ("WFMAGI2_MATERIALS", "IMAGE", "VIDEO", "AUDIO")
    RETURN_NAMES = ("MAGI 素材", "图像", "视频", "独立音频")
    OUTPUT_IS_LIST = (False, True, True, True)
    DESCRIPTION = "双击图片预览和选择区域，单击替换。标准输出按文件顺序逐项传递，保留原视频。MAGI 素材接口需安装 WF-MAGI2。"

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"files": ("STRING", {"default": "{}", "multiline": False})}}

    @classmethod
    def VALIDATE_INPUTS(cls, files="{}"):
        try:
            resolve_files(files)
        except (ValueError, OSError, RuntimeError) as exc:
            return str(exc)
        return True

    @classmethod
    def IS_CHANGED(cls, files="{}"):
        groups, crops = resolve_files(files)
        return crops, tuple((str(path), info.st_size, info.st_mtime_ns)
                     for group in groups.values() for path in group
                     for info in (path.stat(),))

    def collect(self, files="{}"):
        groups, crops = resolve_files(files)
        images = []
        for path, rect in zip(groups["images"], crops):
            pixels = np.array(read_image(path, rect))
            images.append(torch.from_numpy(pixels).unsqueeze(0).float().div_(255))
        videos, audios = [], []
        if groups["video"]:
            from comfy_api.latest import InputImpl
            videos = [InputImpl.VideoFromFile(str(path)) for path in groups["video"]]
        if groups["audio"]:
            from comfy_extras.nodes_audio import load
            for path in groups["audio"]:
                waveform, rate = load(str(path))
                audios.append({"waveform": waveform.unsqueeze(0), "sample_rate": rate})
        # Empty lists break ComfyUI's last-item broadcasting on mixed inputs.
        return (_MagiMaterials(files), *(items or [ExecutionBlocker(None)]
                                         for items in (images, videos, audios)))

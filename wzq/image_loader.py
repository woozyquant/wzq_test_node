"""Interactive multi-image loader for the WZQ custom-node package."""

from __future__ import annotations

import base64
import hashlib
import io
import json
import os
import tempfile
from pathlib import Path

import numpy as np
import torch
from aiohttp import web
from PIL import Image, ImageOps

import folder_paths
import node_helpers
from comfy_execution.graph import ExecutionBlocker
from server import PromptServer

from . import categories


IMAGE_EXTENSIONS = {
    ".jpg", ".jpeg", ".png", ".gif", ".bmp", ".webp", ".tiff", ".tif", ".svg", ".avif"
}
THUMB_SIZE = 512
CUSTOM_SOURCES = ("custom1", "custom2")
ORIGINAL_SUFFIX = " [wzq-original]"
_thumb_dir: str | None = None


def _directory(source: str) -> str:
    getters = {
        "input": folder_paths.get_input_directory,
        "output": folder_paths.get_output_directory,
        "temp": folder_paths.get_temp_directory,
    }
    directory = getters[source]()
    if not directory:
        directory = os.path.join(getattr(folder_paths, "models_dir", os.getcwd()), source)
    os.makedirs(directory, exist_ok=True)
    return os.path.abspath(directory)


def _custom_config_path() -> Path:
    return Path(folder_paths.get_user_directory()) / "wzq_image_loader_folders.json"


def _image_loader_config() -> dict:
    try:
        config = json.loads(_custom_config_path().read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}
    if not isinstance(config, dict) or any(not isinstance(config.get(source, ""), str) for source in CUSTOM_SOURCES):
        raise ValueError("Invalid image loader folder configuration")
    files = config.get("files", [])
    if not isinstance(files, list) or any(not isinstance(path, str) for path in files):
        raise ValueError("Invalid image loader file configuration")
    return config


def _save_image_loader_config(config: dict) -> None:
    config_path = _custom_config_path()
    config_path.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=config_path.parent, delete=False) as handle:
            temporary = Path(handle.name)
            json.dump(config, handle, ensure_ascii=False, indent=2)
        os.replace(temporary, config_path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def _normalise_annotation(name: str) -> str:
    name = (name or "").strip()
    for suffix in ("[input]", "[output]", "[temp]"):
        if name.endswith(suffix) and not name.endswith(" " + suffix):
            return name[: -len(suffix)] + " " + suffix
    return name


def _strip_annotation(name: str) -> tuple[str, str]:
    name = _normalise_annotation(name)
    for source in ("input", "output", "temp"):
        suffix = f" [{source}]"
        if name.endswith(suffix):
            return name[: -len(suffix)], source
    return name, "input"


def _safe_file(source: str, relative_name: str) -> str | None:
    base = _directory(source)
    candidate = os.path.abspath(os.path.join(base, relative_name.replace("/", os.sep)))
    try:
        if os.path.commonpath((base, candidate)) != base:
            return None
    except ValueError:
        return None
    return candidate


def _within_folder(base: str, path: str) -> bool:
    try:
        return os.path.commonpath((base, path)) == base
    except ValueError:
        return False


def _safe_folder(base: str, relative_folder: str) -> str | None:
    relative_folder = (relative_folder or "").replace("/", os.sep)
    candidate = os.path.realpath(os.path.join(base, relative_folder))
    return candidate if _within_folder(base, candidate) and os.path.isdir(candidate) else None


def _original_path(name: str) -> str | None:
    if not os.path.isabs(name) or "\0" in name or Path(name).suffix.lower() not in IMAGE_EXTENSIONS:
        return None
    path = os.path.realpath(name)
    try:
        config = _image_loader_config()
    except (OSError, ValueError):
        return None
    is_registered = Path(path).as_posix() in config.get("files", [])
    in_custom_folder = any(
        config.get(source) and _within_folder(config[source], path) for source in CUSTOM_SOURCES
    )
    return path if (is_registered or in_custom_folder) and os.path.isfile(path) else None


def _annotated_path(name: str) -> str | None:
    name = _normalise_annotation(name)
    if name.endswith(ORIGINAL_SUFFIX):
        return _original_path(name.removesuffix(ORIGINAL_SUFFIX))
    try:
        path = folder_paths.get_annotated_filepath(name)
    except Exception:
        relative_name, source = _strip_annotation(name)
        path = _safe_file(source, relative_name)
    return path if path and os.path.isfile(path) else None


def _thumb_cache() -> str:
    global _thumb_dir
    if _thumb_dir is None:
        _thumb_dir = os.path.join(_directory("temp"), "wzq_image_loader_thumbs")
        os.makedirs(_thumb_dir, exist_ok=True)
    return _thumb_dir


def _routes():
    """Use ComfyUI routes, with a no-op fallback for import-time tooling/tests."""
    instance = getattr(PromptServer, "instance", None)
    if instance is not None:
        return instance.routes

    class _FallbackRoutes:
        def get(self, _path):
            return lambda handler: handler

        def post(self, _path):
            return lambda handler: handler

    return _FallbackRoutes()


routes = _routes()


@routes.get("/wzq/image-loader/folder")
async def wzq_image_loader_get_folders(_request):
    try:
        config = _image_loader_config()
    except (OSError, ValueError):
        return web.json_response({"error": "无法读取文件夹配置。"}, status=500)
    return web.json_response({source: config.get(source, "") for source in CUSTOM_SOURCES})


@routes.post("/wzq/image-loader/folder")
async def wzq_image_loader_set_folder(request):
    try:
        payload = await request.json()
    except ValueError:
        return web.json_response({"error": "无效的文件夹配置。"}, status=400)
    if not isinstance(payload, dict) or payload.get("source") not in CUSTOM_SOURCES:
        return web.json_response({"error": "无效的自定义文件夹。"}, status=400)
    source, path = payload["source"], payload.get("path")
    if not isinstance(path, str) or any(char in path for char in "\0\r\n"):
        return web.json_response({"error": "请输入文件夹的绝对路径。"}, status=400)
    path = path.strip().strip('"')
    if not Path(path).is_absolute():
        return web.json_response({"error": "请输入文件夹的绝对路径。"}, status=400)
    try:
        path = str(Path(path).resolve(strict=True))
        if not os.path.isdir(path):
            return web.json_response({"error": "该路径指向的不是文件夹。"}, status=400)
    except (OSError, RuntimeError):
        return web.json_response({"error": "文件夹不存在或 ComfyUI 无法访问。"}, status=400)
    try:
        config = _image_loader_config()
        config[source] = path
        _save_image_loader_config(config)
    except (OSError, ValueError):
        return web.json_response({"error": "无法保存文件夹配置。"}, status=500)
    return web.json_response({"root": path})


@routes.post("/wzq/image-loader/add")
async def wzq_image_loader_add(request):
    if request.content_type != "application/json":
        return web.json_response({"error": "需要 JSON 请求。"}, status=415)
    try:
        payload = await request.json()
    except ValueError:
        return web.json_response({"error": "无效的图片路径。"}, status=400)
    raw_path = payload.get("path") if isinstance(payload, dict) else None
    if not isinstance(raw_path, str):
        return web.json_response({"error": "请输入图片的绝对路径。"}, status=400)
    raw_path = raw_path.strip()
    if raw_path.startswith('"') and raw_path.endswith('"'):
        raw_path = raw_path[1:-1]
    path = Path(raw_path)
    if not path.is_absolute() or "\0" in raw_path or raw_path.splitlines() != [raw_path]:
        return web.json_response({"error": "请输入图片的绝对路径。"}, status=400)
    try:
        path = path.resolve(strict=True)
        reference = path.as_posix()
        if not path.is_file() or path.suffix.lower() not in IMAGE_EXTENSIONS or reference.splitlines() != [reference]:
            return web.json_response({"error": "请选择支持的图片文件。"}, status=400)
        with node_helpers.pillow(Image.open, path) as image:
            image.verify()
    except (OSError, RuntimeError, SyntaxError, ValueError, Image.DecompressionBombError):
        return web.json_response({"error": "无法读取图片，请检查路径和文件格式。"}, status=400)
    try:
        config = _image_loader_config()
        files = config.setdefault("files", [])
        if reference not in files:
            files.append(reference)
            _save_image_loader_config(config)
    except (OSError, ValueError):
        return web.json_response({"error": "无法保存图片引用。"}, status=500)
    return web.json_response({"reference": reference + ORIGINAL_SUFFIX})


@routes.get("/wzq/image-loader/files")
async def wzq_image_loader_files(request):
    source = request.rel_url.query.get("source", "input")
    if source not in ("input", "output", *CUSTOM_SOURCES):
        return web.json_response({"error": "invalid source"}, status=400)
    custom = source in CUSTOM_SOURCES
    requested_folder = request.rel_url.query.get("folder", "").strip("/\\")
    if custom:
        try:
            base = _image_loader_config().get(source, "")
        except (OSError, ValueError):
            return web.json_response({"error": "无法读取文件夹配置。"}, status=500)
        if not requested_folder and (not base or not os.path.isdir(base)):
            return web.json_response({"root": base, "unavailable": True, "folders": [], "files": []})
    else:
        base = os.path.realpath(_directory(source))
    current = _safe_folder(base, requested_folder) if base else None
    if current is None:
        return web.json_response({"error": "invalid folder"}, status=400)

    current_folder = os.path.relpath(current, base).replace("\\", "/")
    if current_folder == ".":
        current_folder = ""
    folders = []
    files = []
    try:
        with os.scandir(current) as listing:
            entries = list(listing)
    except OSError as error:
        if custom and not requested_folder:
            return web.json_response({"root": base, "unavailable": True, "folders": [], "files": []})
        return web.json_response({"error": str(error)}, status=500)

    for entry in entries:
        relative_name = os.path.relpath(entry.path, base).replace("\\", "/")
        try:
            if entry.is_dir(follow_symlinks=False):
                folders.append({"name": entry.name, "path": relative_name})
                continue
            if not entry.is_file(follow_symlinks=False):
                continue
            if Path(entry.name).suffix.lower() not in IMAGE_EXTENSIONS:
                continue
            if custom and any(char in entry.path for char in "\r\n"):
                continue
            stat = entry.stat(follow_symlinks=False)
            files.append({
                "name": relative_name,
                **({"reference": Path(entry.path).as_posix() + ORIGINAL_SUFFIX} if custom else {}),
                "display_name": entry.name,
                "size": stat.st_size,
                "mtime": stat.st_mtime,
            })
        except OSError:
            continue

    folders.sort(key=lambda item: item["name"].lower())
    files.sort(key=lambda item: (-item["mtime"], item["name"].lower()))
    parent = current_folder.rsplit("/", 1)[0] if "/" in current_folder else ""
    return web.json_response({
        **({"root": base} if custom else {}),
        "folder": current_folder,
        "parent": parent,
        "folders": folders,
        "files": files,
    })


def _crop_image(image, region):
    if not isinstance(region, list) or len(region) != 4 or any(type(n) is not int for n in region):
        return image
    x, y, w, h = region
    if x < 0 or y < 0 or w <= 0 or h <= 0 or x + w > image.width or y + h > image.height:
        return image
    return image.crop((x, y, x + w, y + h))


@routes.get("/wzq/image-loader/thumb")
async def wzq_image_loader_thumb(request):
    query = request.rel_url.query
    name = _normalise_annotation(query.get("name", ""))
    full_size = query.get("full") == "1"
    size = "full" if full_size else THUMB_SIZE
    extension = "png" if full_size else "jpg"
    path = _annotated_path(name)
    if not path:
        return web.Response(text="image not found", status=404)

    stat = os.stat(path)
    if query.get("info") == "1":
        return web.json_response({"size": stat.st_size})

    region = None
    if not full_size and query.get("crop"):
        try:
            region = [int(n) for n in query["crop"].split(",")]
        except ValueError:
            return web.Response(status=400)
        size = f"{size}|{region}"
    digest = hashlib.sha256(f"{path}|{stat.st_mtime_ns}|{stat.st_size}|{size}".encode()).hexdigest()
    cache_path = os.path.join(_thumb_cache(), f"{digest}.{extension}")
    if request.headers.get("If-None-Match") == digest:
        return web.Response(status=304)
    try:
        if os.path.isfile(cache_path):
            with open(cache_path, "rb") as handle:
                data = handle.read()
        else:
            image = node_helpers.pillow(Image.open, path)
            image = ImageOps.exif_transpose(image)
            if getattr(image, "n_frames", 1) > 1:
                image.seek(0)
            image = _crop_image(image, region).convert("RGB")
            buffer = io.BytesIO()
            if full_size:
                image.save(buffer, "PNG")
            else:
                image.thumbnail((THUMB_SIZE, THUMB_SIZE), Image.Resampling.LANCZOS)
                image.save(buffer, "JPEG", quality=88)
            data = buffer.getvalue()
            with open(cache_path, "wb") as handle:
                handle.write(data)
    except Exception as error:
        return web.Response(text=str(error), status=500)
    return web.Response(
        body=data,
        content_type="image/png" if full_size else "image/jpeg",
        headers={"Cache-Control": "no-cache", "ETag": digest},
    )


@routes.post("/wzq/image-loader/delete")
async def wzq_image_loader_delete(request):
    try:
        payload = await request.json()
    except Exception:
        return web.json_response({"error": "invalid json"}, status=400)
    source = payload.get("source", "input")
    if source not in ("input", "output"):
        return web.json_response({"error": "invalid source"}, status=400)
    deleted, errors = [], []
    for name in payload.get("files", []):
        path = _safe_file(source, str(name))
        if not path:
            errors.append(f"{name}: invalid path")
            continue
        try:
            os.remove(path)
            deleted.append(name)
        except OSError as error:
            errors.append(f"{name}: {error}")
    return web.json_response({"deleted": deleted, "errors": errors})


def _load_tensor(name: str, region=None) -> torch.Tensor | None:
    path = _annotated_path(name)
    if not path:
        return None
    try:
        image = node_helpers.pillow(Image.open, path)
        image = ImageOps.exif_transpose(image)
        if getattr(image, "n_frames", 1) > 1:
            image.seek(0)
        array = np.asarray(_crop_image(image, region).convert("RGB"), dtype=np.float32) / 255.0
        return torch.from_numpy(array).unsqueeze(0)
    except Exception as error:
        print(f"[WZQ Image Loader] Failed to load {name!r}: {error}")
        return None


def _decode_mask(mask_data: str, height: int, width: int) -> torch.Tensor:
    if not mask_data:
        return torch.zeros((height, width), dtype=torch.float32)
    try:
        encoded = mask_data.split(",", 1)[1] if mask_data.startswith("data:") else mask_data
        image = Image.open(io.BytesIO(base64.b64decode(encoded))).convert("L")
        if image.size != (width, height):
            image = image.resize((width, height), Image.Resampling.LANCZOS)
        return torch.from_numpy(np.asarray(image, dtype=np.float32) / 255.0)
    except Exception as error:
        print(f"[WZQ Image Loader] Failed to decode mask: {error}")
        return torch.zeros((height, width), dtype=torch.float32)


class WZQImageLoader:
    """Load one or more images selected by the accompanying gallery widget."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "image_list": ("STRING", {"default": "", "multiline": True}),
                "index": ("INT", {"default": 0, "min": 0, "max": 999999}),
                "batch_mode": ("BOOLEAN", {"default": True}),
            },
            "hidden": {
                "mask_data": ("STRING", {"default": ""}),
                "upload_mode": ("STRING", {"default": "append"}),
                "crop_data": ("STRING", {"default": ""}),
            },
        }

    RETURN_TYPES = ("IMAGE", "IMAGE", "MASK")
    RETURN_NAMES = ("图像", "单图", "遮罩")
    OUTPUT_IS_LIST = (True, False, False)
    FUNCTION = "load_images"
    CATEGORY = categories.LOADERS
    DESCRIPTION = "在节点面板中浏览、上传并排列多张图像，输出图像列表、单图与遮罩。"
    OUTPUT_TOOLTIPS = ("所选图像列表。", "当前单张图像。", "图像遮罩。")

    def load_images(self, image_list, index, batch_mode, mask_data="", upload_mode="append", crop_data=""):
        try:
            regions = json.loads(crop_data) if crop_data and upload_mode != "replace" else {}
        except (TypeError, ValueError):
            regions = {}
        if not isinstance(regions, dict):
            regions = {}
        names = [_normalise_annotation(name) for name in (image_list or "").splitlines() if name.strip()]
        images = [image for name in names if (image := _load_tensor(name, regions.get(name))) is not None]
        if not images:
            empty_image = torch.zeros((1, 1, 1, 3), dtype=torch.float32)
            empty_mask = torch.zeros((1, 1), dtype=torch.float32)
            return ([], empty_image, empty_mask)

        selected = max(0, min(int(index), len(images) - 1))
        selected_image = images[selected]
        if not batch_mode:
            _, height, width, _ = images[selected].shape
            return (images, selected_image, _decode_mask(mask_data, height, width))

        max_height = max(image.shape[1] for image in images)
        max_width = max(image.shape[2] for image in images)
        fitted = []
        for image in images:
            _, height, width, _ = image.shape
            if (height, width) == (max_height, max_width):
                fitted.append(image)
                continue
            scale = max(max_height / height, max_width / width)
            resized_width = max(max_width, round(width * scale))
            resized_height = max(max_height, round(height * scale))
            pil = Image.fromarray((image[0].numpy() * 255).round().astype(np.uint8))
            pil = pil.resize((resized_width, resized_height), Image.Resampling.LANCZOS)
            left = (resized_width - max_width) // 2
            top = (resized_height - max_height) // 2
            pil = pil.crop((left, top, left + max_width, top + max_height))
            fitted.append(torch.from_numpy(np.asarray(pil, dtype=np.float32) / 255.0).unsqueeze(0))

        return (
            [torch.cat(fitted, dim=0)],
            selected_image,
            _decode_mask(mask_data, max_height, max_width),
        )


class WZQImageSplit8:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"images": ("IMAGE",)}}

    INPUT_IS_LIST = True
    RETURN_TYPES = ("IMAGE",) * 8
    RETURN_NAMES = tuple(f"image{index}" for index in range(1, 9))
    FUNCTION = "split_images"
    CATEGORY = categories.IMAGE
    DESCRIPTION = "接收图像列表或批次，将前 8 张依次输出。不足 8 张时，未填充的输出跳过下游执行。"

    def split_images(self, images):
        outputs = []
        for batch in images:
            remaining = len(self.RETURN_TYPES) - len(outputs)
            outputs.extend(batch[index:index + 1] for index in range(min(remaining, len(batch))))
            if len(outputs) == len(self.RETURN_TYPES):
                break

        count = len(outputs)
        outputs.extend(ExecutionBlocker(None) for _ in range(count, len(self.RETURN_TYPES)))
        return {"ui": {"wzq_image_count": [count]}, "result": tuple(outputs)}


NODE_CLASS_MAPPINGS = {"WZQImageLoader": WZQImageLoader, "WZQImageSplit8": WZQImageSplit8}
NODE_DISPLAY_NAME_MAPPINGS = {"WZQImageLoader": "WZQ 图像加载器", "WZQImageSplit8": "WZQ 图像拆分（前 8 张）"}

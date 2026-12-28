import logging
import os
from functools import lru_cache

import folder_paths
from PIL import Image

import kornia
import torch
import torch.nn.functional as F

from comfy_api.latest import io
from comfy_extras.nodes_post_processing import ColorTransfer

from . import categories


_FOLDER = "wzq_face_segm"
_MANUAL = "仅使用双遮罩"
_DEFAULT = "face_yolov8m-seg_60.pt"
folder_paths.add_model_folder_path(_FOLDER, os.path.join(folder_paths.models_dir, "ultralytics", "segm"))


@lru_cache(maxsize=1)
def _load_model(path, mtime_ns):
    # 文件更新时间参与缓存键，替换同名权重后重新加载。
    try:
        from ultralytics import YOLO
    except ImportError as exc:
        raise RuntimeError("自动人脸分割需要在 ComfyUI 环境安装 ultralytics，也可以同时连接两张皮肤遮罩。") from exc
    model = YOLO(path)
    if model.task != "segment":
        raise ValueError(f"{path} 不是 YOLO 分割模型，请选择人脸分割权重。")
    return model


def _detect_mask(image, model):
    pixels = image[0, ..., :3].mul(255).clamp(0, 255).byte().cpu().numpy()
    source = Image.fromarray(pixels)
    # 大图缩放后可能漏掉小脸，仅在首次未检出时提高推理分辨率。
    sizes = (640, min(1280, max(source.size))) if max(source.size) > 640 else (640,)
    for size in sizes:
        pred = model.predict(source, imgsz=size, conf=0.35, retina_masks=True, verbose=False)[0]
        if pred.masks is not None and len(pred.boxes):
            index = pred.boxes.conf.argmax().item()
            return pred.masks.data[index].to(device=image.device, dtype=torch.float32)
    return None


def _face_crop(image, model, skin_mask, feather):
    mask = None
    if model is not None:
        mask = _detect_mask(image, model)
        if mask is None:
            return None
    h, w = image.shape[1:3]
    if skin_mask is not None:
        skin_mask = skin_mask.to(device=image.device, dtype=torch.float32)
        if skin_mask.shape != (h, w):
            skin_mask = F.interpolate(skin_mask[None, None], size=(h, w),
                                      mode="bilinear", align_corners=False)[0, 0]
        mask = skin_mask if mask is None else mask * skin_mask
    mask = mask.clamp(0, 1)
    # 保留软边和羽化空间，避免对整张图做颜色变换。
    ys = torch.where(mask.amax(dim=1) > 0)[0]
    xs = torch.where(mask.amax(dim=0) > 0)[0]
    if not len(ys) or not len(xs):
        return None
    region = (slice(max(0, int(ys[0]) - feather), min(h, int(ys[-1]) + feather + 1)),
              slice(max(0, int(xs[0]) - feather), min(w, int(xs[-1]) + feather + 1)))
    rgb = image[0, *region, :3]
    mask = mask[region]
    skin = rgb[mask >= 0.5]
    if not len(skin):
        return None
    return region, rgb, mask, skin


class WZQFaceColorMatch(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        models = [name for name in folder_paths.get_filename_list(_FOLDER) if name.lower().endswith(".pt")]
        models.sort(key=lambda name: name != _DEFAULT)
        models.append(_MANUAL)
        return io.Schema(
            node_id="WZQFaceColorMatch",
            display_name="人脸肤色匹配",
            category=categories.IMAGE,
            search_aliases=["face color match", "skin tone match", "换头肤色"],
            description="自动裁出两张图中置信度最高的人脸，用原生 Transfer Color 匹配肤色，再按软遮罩贴回原位。",
            inputs=[
                io.Image.Input("target", display_name="目标图"),
                io.Image.Input("reference", display_name="肤色参考图"),
                io.Combo.Input("method", display_name="Transfer Color 方法",
                    options=["reinhard_lab", "mkl_lab", "histogram"], default="reinhard_lab"),
                io.Float.Input("strength", display_name="校色强度", default=0.65, min=0.0, max=1.0, step=0.01),
                io.Int.Input("feather", display_name="边缘羽化", default=12, min=0, max=64,
                    tooltip="原图像素。设为 0 时直接使用人脸分割遮罩。"),
                io.Combo.Input("model_name", display_name="分割模型", options=models, default=models[0],
                    tooltip="读取 models/ultralytics/segm 下的 .pt 模型。同时连接两张遮罩时跳过模型加载。"),
                io.Mask.Input("target_skin_mask", display_name="目标皮肤遮罩", optional=True,
                    tooltip="白色区域参与肤色取样和贴回。仅接一张时与自动检测的人脸遮罩取交集。"),
                io.Mask.Input("reference_skin_mask", display_name="参考皮肤遮罩", optional=True,
                    tooltip="白色区域参与参考图的肤色取样。仅接一张时与自动检测的人脸遮罩取交集。"),
            ],
            outputs=[
                io.Image.Output(display_name="校色图"),
                io.Mask.Output(display_name="校色遮罩"),
            ],
        )

    @classmethod
    def execute(cls, target, reference, method, strength, feather, model_name,
                target_skin_mask=None, reference_skin_mask=None):
        blend_mask = target.new_zeros(target.shape[:3])
        if strength == 0:
            return io.NodeOutput(target, blend_mask)
        model = None
        if target_skin_mask is None or reference_skin_mask is None:
            if model_name == _MANUAL:
                raise ValueError("请同时连接目标和参考皮肤遮罩，或将人脸分割 .pt 模型放入 models/ultralytics/segm 后刷新并选择。")
            path = folder_paths.get_full_path_or_raise(_FOLDER, model_name)
            model = _load_model(path, os.stat(path).st_mtime_ns)

        result = target.clone()
        skipped = 0
        last_ref_key = None
        ref_face = None
        for i in range(len(target)):
            ref_index = min(i, len(reference) - 1)
            ref_mask_index = 0 if reference_skin_mask is None else min(i, len(reference_skin_mask) - 1)
            ref_key = (ref_index, ref_mask_index)
            if ref_key != last_ref_key:
                ref_mask = None if reference_skin_mask is None else reference_skin_mask[ref_mask_index]
                ref_face = _face_crop(reference[ref_index:ref_index + 1], model, ref_mask, 0)
                last_ref_key = ref_key

            target_mask = None if target_skin_mask is None else target_skin_mask[min(i, len(target_skin_mask) - 1)]
            face = None if ref_face is None else _face_crop(target[i:i + 1], model, target_mask, feather)
            if face is None:
                skipped += 1
                continue

            region, rgb, mask, skin = face
            # Transfer Color takes statistics from frame 0 and applies them to the intact crop in frame 1.
            pixel_count = rgb.shape[0] * rgb.shape[1]
            indices = torch.arange(pixel_count, device=rgb.device) * len(skin) // pixel_count
            stats_frame = skin[indices].reshape_as(rgb)
            matched = ColorTransfer.execute(
                torch.stack((stats_frame, rgb)), ref_face[3][None, None], method,
                {"source_stats": "target_frame", "target_index": 0}, strength,
            )[0][1].to(device=rgb.device, dtype=torch.float32)

            if feather:
                kernel = 2 * feather + 1
                mask = kornia.filters.gaussian_blur2d(mask[None, None], (kernel, kernel),
                                                       (feather / 3, feather / 3), border_type="constant")[0, 0]
            result[i, *region, :3] = torch.lerp(rgb.float(), matched, mask.unsqueeze(-1))
            blend_mask[i, *region] = mask

        if skipped:
            logging.warning("人脸肤色匹配：%d 帧没有可用的人脸或皮肤遮罩，已跳过。", skipped)
        return io.NodeOutput(result, blend_mask)

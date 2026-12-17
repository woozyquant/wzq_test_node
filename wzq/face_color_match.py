import logging

import kornia
import torch
import torch.nn.functional as F

from comfy_api.latest import io
from comfy_extras.nodes_post_processing import ColorTransfer

from . import categories


def _face_crop(image, detector, skin_mask):
    _, faces = detector.detect(image[..., :3], threshold=0.35, dilation=0, crop_factor=1.5)
    face = max(faces, key=lambda seg: seg.confidence, default=None)
    if face is None:
        return None

    x1, y1, x2, y2 = face.crop_region
    region = (slice(y1, y2), slice(x1, x2))
    rgb = image[0, *region, :3]
    mask = torch.as_tensor(face.cropped_mask, device=rgb.device, dtype=torch.float32)
    if skin_mask is not None:
        skin_mask = skin_mask.to(mask)
        if skin_mask.shape != image.shape[1:3]:
            skin_mask = F.interpolate(skin_mask[None, None], size=image.shape[1:3],
                                      mode="bilinear", align_corners=False)[0, 0]
        mask = mask * skin_mask[region]
    mask = mask.clamp(0, 1)
    skin = rgb[mask >= 0.5]
    if not len(skin):
        return None
    return region, rgb, mask, skin


class WZQFaceColorMatch(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="WZQFaceColorMatch",
            display_name="人脸肤色匹配",
            category=categories.IMAGE,
            search_aliases=["face color match", "skin tone match", "换头肤色"],
            description="自动裁出两张图中置信度最高的人脸，用原生 Transfer Color 匹配肤色，再按软遮罩贴回原位。",
            inputs=[
                io.Image.Input("target", display_name="目标图"),
                io.Image.Input("reference", display_name="肤色参考图"),
                io.Custom("SEGM_DETECTOR").Input("face_detector", display_name="人脸分割器",
                    tooltip="在 UltralyticsDetectorProvider 选择 segm/face_yolov8m-seg_60.pt，并连接 SEGM_DETECTOR 输出。"),
                io.Combo.Input("method", display_name="Transfer Color 方法",
                    options=["reinhard_lab", "mkl_lab", "histogram"], default="reinhard_lab"),
                io.Float.Input("strength", display_name="校色强度", default=0.65, min=0.0, max=1.0, step=0.01),
                io.Int.Input("feather", display_name="边缘羽化", default=12, min=0, max=64,
                    tooltip="原图像素。设为 0 时直接使用人脸分割遮罩。"),
                io.Mask.Input("target_skin_mask", display_name="目标皮肤遮罩", optional=True, advanced=True,
                    tooltip="白色区域参与肤色取样和贴回。与自动检测的人脸遮罩取交集。"),
                io.Mask.Input("reference_skin_mask", display_name="参考皮肤遮罩", optional=True, advanced=True,
                    tooltip="白色区域参与参考图的肤色取样。与自动检测的人脸遮罩取交集。"),
            ],
            outputs=[
                io.Image.Output(display_name="校色图"),
                io.Mask.Output(display_name="校色遮罩"),
            ],
        )

    @classmethod
    def execute(cls, target, reference, face_detector, method, strength, feather,
                target_skin_mask=None, reference_skin_mask=None):
        blend_mask = target.new_zeros(target.shape[:3])
        if strength == 0:
            return io.NodeOutput(target, blend_mask)
        if not callable(getattr(face_detector, "detect", None)):
            raise ValueError("人脸肤色匹配需要人脸分割模型。请在 UltralyticsDetectorProvider 选择 "
                             "segm/face_yolov8m-seg_60.pt，并连接 SEGM_DETECTOR 输出。")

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
                ref_face = _face_crop(reference[ref_index:ref_index + 1], face_detector, ref_mask)
                last_ref_key = ref_key

            target_mask = None if target_skin_mask is None else target_skin_mask[min(i, len(target_skin_mask) - 1)]
            face = None if ref_face is None else _face_crop(target[i:i + 1], face_detector, target_mask)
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

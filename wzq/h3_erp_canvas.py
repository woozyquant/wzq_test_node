import math

import torch
from comfy_api.latest import io

from . import categories


class H3ERPCanvas(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="H3ERPCanvas",
            display_name="H3 Image 360° ERP Canvas",
            category=categories.MINIMAX_H3,
            inputs=[
                io.Image.Input("image"),
                io.Float.Input("horizontal_fov", default=75.0, min=1.0, max=179.0, step=0.5),
            ],
            outputs=[io.Image.Output()],
        )

    @classmethod
    def execute(cls, image, horizontal_fov):
        batch, height, width, _ = image.shape
        half = 704
        canvas = image.new_zeros((batch, half, 2 * half, 3))
        canvas[..., 1] = 1

        # Inverse perspective projection on the front hemisphere, at pixel centres.
        angle = (torch.arange(half, device=image.device, dtype=torch.float32) + 0.5 - half / 2) * (math.pi / half)
        scale = math.tan(math.radians(horizontal_fov) / 2)
        x = angle.tan() / scale
        y = x[:, None] * (width / height) / angle.cos()
        grid = torch.stack((x.expand_as(y), y), dim=-1)
        photo = torch.nn.functional.grid_sample(image[..., :3].movedim(-1, 1), grid.expand(batch, -1, -1, -1),
                                                padding_mode="border", align_corners=False)
        front = canvas[:, :, half // 2:3 * half // 2]
        front.copy_(torch.where((grid.abs() <= 1).all(dim=-1, keepdim=True), photo.movedim(1, -1), front))
        return io.NodeOutput(canvas)

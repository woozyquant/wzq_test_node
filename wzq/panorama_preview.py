from comfy_api.latest import io, ui

from . import categories


class WZQPanoramaPreview(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="WZQPanoramaPreview",
            display_name="WZQ 360° 全景预览",
            category=categories.IMAGE,
            inputs=[io.Image.Input("images")],
            outputs=[],
            is_output_node=True,
        )

    @classmethod
    def execute(cls, images):
        return io.NodeOutput(ui={"wzq_panoramas": ui.PreviewImage(images, cls=cls).values})

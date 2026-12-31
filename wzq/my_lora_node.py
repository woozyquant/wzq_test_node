import os
import json
import folder_paths
import comfy.utils
import comfy.sd

from . import categories


class AnyType(str):
    """A wildcard ComfyUI type used by dynamic widget inputs."""

    def __ne__(self, __value: object) -> bool:
        return False


class FlexibleOptionalInputType(dict):
    """Accept optional input names that are created dynamically by the frontend."""

    def __init__(self, input_type, data=None):
        super().__init__(data or {})
        self.input_type = input_type
        self.data = data or {}

    def __getitem__(self, key):
        if key in self.data:
            return self.data[key]
        return (self.input_type,)

    def __contains__(self, key):
        return True


ANY_TYPE = AnyType("*")


class MyLoraLoaderModelOnly:
    def __init__(self):
        # 初始化缓存，避免重复读取硬盘上的 LoRA 文件
        self.loaded_lora = None

    @classmethod
    def INPUT_TYPES(s):
        return {
            "required": {
                "model": ("MODEL",),
                "lora_name": (folder_paths.get_filename_list("loras"), ),
                "strength_model": ("FLOAT", {"default": 1.0, "min": -20.0, "max": 20.0, "step": 0.01}),
            }
        }

    RETURN_TYPES = ("MODEL",)
    RETURN_NAMES = ("MODEL",)
    FUNCTION = "apply_lora_model_only"
    CATEGORY = categories.LORA  # 节点在菜单中显示的位置
    DESCRIPTION = "给 MODEL 加载单个 LoRA，只作用于模型权重，不修改 CLIP。"
    OUTPUT_TOOLTIPS = ("已应用 LoRA 的模型。",)

    def apply_lora_model_only(self, model, lora_name, strength_model):
        # 1. 如果强度为0，直接返回原模型，不做任何处理
        if strength_model == 0:
            return (model,)

        # 2. 获取 LoRA 文件的绝对路径
        lora_path = folder_paths.get_full_path("loras", lora_name)
        lora = None

        # 3. 简单的缓存逻辑：如果加载的文件和上次一样，就直接用内存里的
        if self.loaded_lora is not None:
            if self.loaded_lora[0] == lora_path:
                lora = self.loaded_lora[1]
            else:
                self.loaded_lora = None

        # 4. 如果没命中缓存，从硬盘加载
        if lora is None:
            lora = comfy.utils.load_torch_file(lora_path, safe_load=True)
            self.loaded_lora = (lora_path, lora)

        # 5. 核心逻辑：调用 ComfyUI 内部函数
        # 参数顺序：model, clip, lora, strength_model, strength_clip
        # 我们这里把 clip 设为 None，strength_clip 设为 0
        model_lora, _ = comfy.sd.load_lora_for_models(model, None, lora, strength_model, 0)

        return (model_lora,)


class MyMultiLoraLoaderModelOnly:
    """Apply any number of LoRAs to a model without touching CLIP."""

    def __init__(self):
        # Per-node cache: re-queuing does not re-read unchanged LoRA files.
        self.loaded_loras = {}

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {},
            "optional": FlexibleOptionalInputType(
                ANY_TYPE,
                data={
                    "model": ("MODEL",),
                },
            ),
        }

    RETURN_TYPES = ("MODEL",)
    RETURN_NAMES = ("MODEL",)
    FUNCTION = "apply_loras_model_only"
    CATEGORY = categories.LORA
    DESCRIPTION = "在节点面板中动态增删任意数量的 LoRA 并逐个作用于 MODEL，不修改 CLIP。"
    OUTPUT_TOOLTIPS = ("已依次应用全部启用 LoRA 的模型。",)

    def apply_loras_model_only(self, model=None, **kwargs):
        if model is None:
            return (None,)

        model_lora = model
        active_lora_paths = set()
        for key, config in kwargs.items():
            if not key.lower().startswith("lora_"):
                continue
            if not isinstance(config, dict) or not config.get("on", True):
                continue

            lora_name = config.get("lora")
            if not lora_name or lora_name == "None":
                continue

            try:
                strength_model = float(config.get("strength", 1.0))
            except (TypeError, ValueError) as error:
                raise ValueError(f"LoRA「{lora_name}」的模型强度无效。") from error

            if strength_model == 0:
                continue

            lora_path = folder_paths.get_full_path("loras", lora_name)
            if not lora_path or not os.path.isfile(lora_path):
                raise FileNotFoundError(f"找不到 LoRA 文件：{lora_name}")

            active_lora_paths.add(lora_path)
            lora = self.loaded_loras.get(lora_path)
            if lora is None:
                lora = comfy.utils.load_torch_file(lora_path, safe_load=True)
                self.loaded_loras[lora_path] = lora

            # Model only: CLIP is deliberately None and its strength is zero.
            model_lora, _ = comfy.sd.load_lora_for_models(
                model_lora, None, lora, strength_model, 0
            )

        self.loaded_loras = {
            path: lora
            for path, lora in self.loaded_loras.items()
            if path in active_lora_paths
        }
        return (model_lora,)
    
class AnyType111(str):
    def __ne__(self, __value: object) -> bool:
        return False

ANY111 = AnyType111("*")    

class MyLocalLoraOnlyGallery:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "hidden": {
                "unique_id": "UNIQUE_ID",
                "selection_data": ("STRING", {"default": "[]", "multiline": True, "forceInput": True})
            }
        }

    RETURN_TYPES = (ANY111, "STRING")
    RETURN_NAMES = ("loraName", "prompt")

    FUNCTION = "load_loras"
    CATEGORY = categories.LORA
    OUTPUT_NODE = True
    DESCRIPTION = "本地 LoRA 图库面板：浏览并勾选本地 LoRA，输出所选 LoRA 的名称和自定义提示词。"
    OUTPUT_TOOLTIPS = ("所选 LoRA 的文件名。", "所选 LoRA 的自定义提示词。")

    def load_loras(self, unique_id, selection_data="[]", **kwargs):
        try:
            lora_configs = json.loads(selection_data)
        except (TypeError, json.JSONDecodeError):
            lora_configs = []
        for config in reversed(lora_configs):
            if config.get("on", True) and config.get("lora"):
                return config["lora"], config.get("prompt", "")
        return "", ""

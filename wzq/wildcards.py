import json
import logging
import random
import re
from pathlib import Path

import yaml

import folder_paths
from comfy_api.latest import io

from . import categories


_ROOT = Path(__file__).resolve().parents[1]
_STRING_INPUTS = ("string1", "string2")
_FOLDERS = (_ROOT.parent / "ComfyUI-Easy-Use" / "wildcards", _ROOT / "wildcards")


def _files():
    for folder in _FOLDERS:
        for path in sorted(folder.rglob("*")):
            if path.suffix.lower() in (".txt", ".yaml", ".yml", ".json") and path.is_file():
                yield folder, path


def _load_words():
    words = {}

    def add(key, value):
        if isinstance(value, dict):
            for name, entries in value.items():
                add(f"{key}/{name}", entries)
        elif isinstance(value, list):
            words[key.replace("\\", "/").lower()] = [str(item) for item in value]

    for folder, path in _files():
        try:
            data = path.read_text(encoding="utf-8-sig")
            ext = path.suffix.lower()
            if ext == ".txt":
                add(path.relative_to(folder).with_suffix("").as_posix(), data.splitlines())
            else:
                mapping = json.loads(data) if ext == ".json" else yaml.safe_load(data)
                if isinstance(mapping, dict):
                    for key, entries in mapping.items():
                        add(str(key), entries)
        except (OSError, UnicodeError, json.JSONDecodeError, yaml.YAMLError) as error:
            logging.warning("wzq Wildcards: %s (%s)", path, error)
    return words


def _expand(text, words, seed, string_inputs=None):
    rng = random.Random(seed)

    def choose(match):
        body = match[1]
        count, separator = 1, " "
        prefix = re.match(r"(\d+)?(?:-(\d+))?\$\$", body)
        if prefix and any(prefix.groups()):
            low = int(prefix[1] or 1)
            count = rng.randint(low, int(prefix[2] or low))
            body = body[prefix.end():]
            if "$$" in body.split("|", 1)[0]:
                separator, body = body.split("$$", 1)

        options, weights = [], []
        for item in body.split("|"):
            weight = re.match(r"\s*(\d+(?:\.\d+)?)::", item)
            weights.append(float(weight[1]) if weight else 1)
            options.append(item[weight.end():] if weight else item)
        if count > len(options):
            return separator.join(options)
        chosen = []
        while len(chosen) < count and any(weights):
            index = rng.choices(range(len(options)), weights)[0]
            weights.pop(index)
            item = options.pop(index)
            if item not in chosen:
                chosen.append(item)
        return separator.join(chosen)

    def lookup(match):
        key = match[1].replace("\\", "/").lower()
        if string_inputs and key in string_inputs:
            return match[0]
        choices = words.get(key)
        if choices is None and "*" in key:
            pattern = re.compile(re.escape(key).replace(r"\*", ".*"))
            choices = [item for name, items in words.items() if pattern.match(name) for item in items]
        elif choices is None and "/" not in key:
            choices = [item for name, items in words.items() if name.endswith("/" + key) for item in items]
        return rng.choice(choices) if choices else match[0]

    for _ in range(100):
        previous = text
        while True:
            text, n = re.subn(r"\{([^{}]*)\}", choose, text)
            if not n:
                break
        text = re.sub(r"__([^\r\n]+?)__", lookup, text)
        if text == previous:
            break
    # Insert connected text literally, without re-expanding it or consuming RNG.
    if string_inputs:
        text = re.sub(r"__([^\r\n]+?)__", lambda m: string_inputs.get(m[1].lower(), m[0]), text)
    return text


class WZQWildcards(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        keys = dict.fromkeys((*_STRING_INPUTS, *_load_words()))
        return io.Schema(
            node_id="WZQWildcards",
            display_name="wzq Wildcards",
            category=categories.TEXT,
            inputs=[
                io.String.Input("text", default="", multiline=True, dynamic_prompts=False, placeholder="__example__ 或 {红色|蓝色}"),
                io.Combo.Input("lora", display_name="添加 LoRA", options=["选择 LoRA"] + folder_paths.get_filename_list("loras")),
                io.Combo.Input("wildcard", display_name="添加通配符", options=["选择通配符"] + [f"__{key}__" for key in keys]),
                io.Int.Input("seed", default=0, min=0, max=2**50, control_after_generate=True),
                io.Boolean.Input("multiline_mode", default=False, tooltip="开启后逐行输出，每行使用相同种子。"),
                *(io.String.Input(name, optional=True, force_input=True, tooltip=f"替换 __{name}__") for name in _STRING_INPUTS),
            ],
            outputs=[
                io.String.Output(id="output_text", display_name="text", is_output_list=True),
                io.String.Output(id="populated_text", display_name="populated_text", is_output_list=True),
            ],
        )

    @classmethod
    def fingerprint_inputs(cls, **kwargs):
        return [(str(path), path.stat().st_mtime_ns) for _, path in _files()]

    @classmethod
    def execute(cls, text, seed, multiline_mode, **kwargs):
        words = _load_words()
        lines = text.split("\n") if multiline_mode else [text]
        strings = {name: kwargs[name] for name in _STRING_INPUTS if kwargs.get(name) is not None}
        return io.NodeOutput(lines, [_expand(line, words, seed, strings) for line in lines])

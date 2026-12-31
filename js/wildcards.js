import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

app.registerExtension({
    name: "wzq.Wildcards",
    nodeCreated(node) {
        if (node.comfyClass !== "WZQWildcards") return;
        const widget = name => node.widgets.find(w => w.name === name);
        const text = widget("text");
        const wildcard = widget("wildcard");
        for (const selector of [widget("lora"), wildcard]) {
            const initial = selector.options.values[0];
            selector.serializeValue = () => initial;
            selector.callback = value => {
                if (!value || value === initial) return;
                selector.value = initial;
                text.value += selector === wildcard
                    ? (text.value ? ", " : "") + value
                    : "<lora:" + value.replace(/\.safetensors$/i, "") + ">";
                text.callback?.(text.value);
                node.setDirtyCanvas(true);
            };
        }
        node.addWidget("button", "刷新词库", null, async () => {
            const response = await api.fetchApi("/object_info/WZQWildcards", { cache: "no-store" });
            if (!response.ok) throw new Error("刷新词库失败");
            const info = (await response.json()).WZQWildcards.input.required;
            wildcard.options.values = info.wildcard[1].options;
            node.setDirtyCanvas(true);
        }, { serialize: false });
    },
});

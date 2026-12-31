import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { showImagePreview } from "./image_preview.js";

const groups = [
    ["images", "图片", 9, 3, ".jpg,.jpeg,.png,.webp,.gif,.bmp"],
    ["video", "视频", 10, 1, ".mp4,.mov,.mkv,.webm,.m4v,.avi"],
    ["audio", "音频", 10, 3, ".wav,.mp3,.flac,.aac,.ogg,.opus,.m4a"],
];
const css = `
:host {display:block;color:#e5e7ea;font:13px system-ui;background:#212328;border-radius:10px;overflow:auto}
main {padding:10px;display:grid;grid-template-columns:minmax(0,1fr);gap:8px}
header,section {display:flex;align-items:center;gap:8px;height:22px}
header {font-weight:600;color:#97e0d0}
small {color:#afb8c6}
button {cursor:pointer;color:inherit;background:#373d46;border:0;border-radius:5px;font:12px system-ui}
button:hover,button:focus-visible {background:#485d65}
section button {margin-left:auto;padding:2px 6px}
.grid {display:grid;gap:6px;grid-template-columns:repeat(3,minmax(0,1fr))}
.cell {height:54px;position:relative;min-width:0}
.images .cell {height:78px}
.pick {width:100%;height:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:20px 6px 0}
.empty {border:1px dashed #58606c;background:#292d34;color:#aab5c4;font-size:22px;padding:0}
.images .pick {padding:0}
.pick.cropped {outline:1px solid #97e0d0;outline-offset:-1px}
img {display:block;width:100%;height:100%;object-fit:contain}
.badge,.remove {position:absolute;top:3px;padding:1px 5px;background:#112a29ed;color:#acf2df;left:3px}
.remove {right:3px;left:auto;background:#262630e6;color:white;font-size:15px;line-height:18px}
.remove:hover {background:#98464e}
.over {outline:2px solid #97e0d0;border-radius:5px}
footer {font-size:12px;line-height:18px;color:#acb9c8;overflow-wrap:anywhere}
`;

function parse(raw) {
    const state = JSON.parse(raw);
    if (!state || typeof state !== "object" || Array.isArray(state)) throw Error("素材清单无效");
    for (const [key, label, max, , accept] of groups) {
        const extensions = accept.split(",");
        let list = state[key] ?? [];
        if (key !== "images" && typeof list === "string") list = list ? [list] : [];
        if (!Array.isArray(list) || list.length > max || list.some(x =>
            typeof x !== "string" || /[\\:\0]/.test(x) ||
            x.split("/").some(part => !part || part === "." || part === "..") ||
            !extensions.some(ext => x.toLowerCase().endsWith(ext))))
            throw Error(label + "清单无效");
        state[key] = list;
    }
    state.crops = state.images.map((_, i) => {
        const rect = state.crops?.[i];
        return Array.isArray(rect) && rect.length === 4 && rect.every(Number.isSafeInteger) ? rect : null;
    });
    state.sound ??= true;
    return state;
}

function insertToken(node, token) {
    const targets = new Set((node.outputs[0]?.links || []).map(id => {
        const link = node.graph.links[id];
        return link && node.graph.getNodeById(link.target_id);
    }).filter(n => n?.type === "WFMAGI2TextEncode"));
    const field = targets.size === 1 && [...targets][0].widgets.find(w => w.name === "prompt");
    if (!field) return "请连接一个 MAGI 提示词编码节点，或手动输入 " + token;
    const text = field.value || "";
    const el = field.inputEl;
    const start = el?.selectionStart || text.length;
    const end = el?.selectionEnd || start;
    const addition = (start && !/\s$/.test(text.slice(0, start)) ? " " : "") + token + " ";
    node.graph.beforeChange?.();
    try {
        field.value = text.slice(0, start) + addition + text.slice(end);
        field.callback?.(field.value);
        el?.setSelectionRange?.(start + addition.length, start + addition.length);
    } finally {
        node.graph.afterChange?.();
    }
    return "已插入 " + token;
}

function mountPanel(node) {
    if (node._wzqMaterials) return;
    const widget = node.widgets?.find(w => w.name === "files")
        ?? node.addWidget("text", "files", "{}", null, {serialize:true});
    widget.type = "hidden";
    widget.hidden = true;
    widget.computeSize = () => [0, 0];
    const host = document.createElement("div");
    const root = host.attachShadow({mode:"open"});
    function add(parent, tag, text = "", cls = "") {
        const elem = document.createElement(tag);
        elem.className = cls;
        elem.textContent = text;
        parent.append(elem);
        return elem;
    }
    add(root, "style", css);
    const panel = add(root, "main");
    const mode = add(panel, "header");
    const sections = groups.map(([key, label]) => {
        const title = add(panel, "section", label);
        const count = add(title, "small");
        const sound = key === "video" ? add(title, "button", "", "sound") : null;
        if (sound) sound.onclick = () => !busy && commit({sound:!state.sound});
        return {count, sound, grid:add(panel, "div", "", "grid " + key)};
    });
    const note = document.createElement("footer");
    note.setAttribute("role", "status");
    panel.append(note);
    let previews = new Map();
    let dialog, replaceTimer;
    let raw = "{}", state = parse(raw), busy = false, height = 370;
    function commit(patch) {
        node.graph?.beforeChange?.();
        try {
            const next = {...state, ...patch};
            if (!next.crops.some(Boolean)) delete next.crops;
            widget.value = JSON.stringify(next);
            restore();
            widget.callback?.(widget.value);
        } finally {
            node.graph?.afterChange?.();
        }
    }

    function spliceFiles(key, index, removeCount, names = []) {
        const list = [...state[key]];
        list.splice(index, removeCount, ...names);
        const patch = {[key]:list};
        if (key === "images") {
            patch.crops = [...state.crops];
            patch.crops.splice(index, removeCount, ...names.map(() => null));
        }
        commit(patch);
    }

    function editImage(index) {
        if (busy || dialog?.open) return;
        const file = state.images[index], original = raw;
        const initial = state.crops[index];
        dialog = showImagePreview(file, file.split("/").pop(), initial, rect => {
            if (original !== raw || !node.graph || String(initial) === String(rect)) return;
            const crops = [...state.crops];
            crops[index] = rect;
            commit({crops});
        });
        dialog.addEventListener("close", () => { dialog = null; }, {once:true});
    }

    async function upload(spec, index, files) {
        if (busy || !files.length) return;
        const [key, label, limit, , accept] = spec;
        const list = [...state[key]];
        const replace = index < list.length ? 1 : 0;
        const graph = node.graph, original = raw;
        busy = true;
        try {
            if (list.length + files.length - replace > limit) throw Error(label + "最多 " + limit + " 个");
            for (const file of files) {
                if (!file.size || !accept.split(",").some(ext => file.name.toLowerCase().endsWith(ext)))
                    throw Error("请选择非空的" + label + "文件 " + accept);
            }
            const names = [];
            for (const file of files) {
                note.textContent = "上传中 " + (names.length + 1) + " / " + files.length;
                const form = new FormData();
                form.append("image", file);
                form.append("type", "input");
                form.append("overwrite", "false");
                const res = await api.fetchApi("/upload/image", {method:"POST", body:form});
                if (!res.ok) throw Error("上传失败 " + res.status + "，请检查文件大小和格式");
                const result = await res.json();
                if (!result.name || graph !== node.graph || original !== raw)
                    throw Error("节点已更改或上传结果无效，未覆盖当前素材");
                names.push([result.subfolder, result.name].filter(Boolean).join("/"));
            }
            spliceFiles(key, index, replace, names);
        } catch (error) {
            note.textContent = error.message;
        } finally {
            busy = false;
        }
    }

    function render() {
        const n = state.images.length;
        const label = n > 1 ? "多图参考" : n ? "首帧图生视频" :
            state.video.length || state.audio.length ? "音视频参考" : "文生视频";
        if (mode.textContent !== label) mode.textContent = label;
        let ref = 0;
        height = 390;
        for (const [index, spec] of groups.entries()) {
            const [key, label, max, min, accept] = spec;
            const list = state[key];
            const section = sections[index];
            const {sound, grid} = section;
            if (sound) {
                sound.hidden = !list.length;
                const text = state.sound ? "MAGI 原声开" : "MAGI 原声关";
                if (sound.textContent !== text) sound.textContent = text;
            }
            const count = Math.min(max, Math.max(min, list.length + 1));
            height += (Math.ceil(count / 3) - 1) * (key === "images" ? 84 : 60);
            // A single image is a first frame and consumes no reference number.
            const offset = ref;
            if (key !== "images" || n !== 1) ref += list.length;
            const cropKey = key === "images" ? JSON.stringify(state.crops) : "";
            if (section.cropKey === cropKey && section.offset === offset && section.files.length === list.length &&
                list.every((file, i) => section.files[i] === file)) continue;
            section.cropKey = cropKey;
            section.offset = offset;
            section.files = list;
            section.count.textContent = list.length + " / " + max;
            grid.replaceChildren();
            grid.style.gridTemplateColumns = count < 3 ? "repeat(" + count + ", minmax(0,1fr))" : "";
            const previous = previews;
            if (key === "images") previews = new Map();
            for (let i = 0; i < count; i++) {
                const file = list[i];
                const cell = add(grid, "div", "", "cell");
                const pick = add(cell, "button", file ? "" : "+", file ? "pick" : "pick empty");
                const editable = key === "images" && file;
                pick.title = editable ? "双击预览和选择区域，单击替换 " + file :
                    file ? "替换 " + file : "选择或拖入" + label + "，支持多选";
                pick.setAttribute("aria-label", pick.title);
                const choose = () => {
                    if (busy) return;
                    const input = document.createElement("input");
                    input.type = "file";
                    input.accept = accept;
                    input.multiple = !file;
                    input.onchange = () => upload(spec, i, [...input.files]);
                    input.click();
                };
                pick.onclick = choose;
                if (editable) {
                    pick.onclick = event => {
                        clearTimeout(replaceTimer);
                        if (!event.detail) return choose();
                        if (event.detail === 1) replaceTimer = setTimeout(choose, 400);
                    };
                    pick.ondblclick = event => {
                        event.preventDefault();
                        event.stopPropagation();
                        clearTimeout(replaceTimer);
                        editImage(i);
                    };
                }
                for (const event of ["dragenter","dragover","dragleave","drop"]) {
                    cell.addEventListener(event, e => {
                        if (!e.dataTransfer.types.includes("Files")) return;
                        e.preventDefault();
                        e.stopPropagation();
                        cell.classList.toggle("over", event === "dragenter" || event === "dragover");
                        if (event === "drop") upload(spec, i, [...e.dataTransfer.files]);
                    });
                }
                if (!file) continue;
                const filename = file.split("/").pop();
                if (key === "images") {
                    // Keep one element per occurrence, including repeated files.
                    const rect = state.crops[i];
                    const url = "/wzq/image-loader/thumb?name=" + encodeURIComponent(file)
                        + (rect ? "&crop=" + rect.join(",") : "");
                    if (rect) pick.className += " cropped";
                    let img = previous.get(url)?.pop();
                    if (!img) {
                        img = document.createElement("img");
                        img.alt = filename;
                        img.draggable = false;
                        img.decoding = "async";
                        img.onerror = () => { if (img.isConnected) note.textContent = "图片不可用 " + filename; };
                        img.src = api.apiURL(url);
                    }
                    pick.append(img);
                    if (!previews.has(url)) previews.set(url, []);
                    previews.get(url).push(img);
                } else pick.textContent = filename;
                if (key === "images" && n === 1) add(cell, "span", "首帧", "badge");
                else {
                    const token = "ref_" + (offset + i + 1);
                    const badge = add(cell, "button", token, "badge");
                    badge.title = "插入提示词";
                    badge.onclick = () => { note.textContent = insertToken(node, token); };
                }
                const remove = add(cell, "button", "×", "remove");
                remove.title = "移除引用，保留文件";
                remove.onclick = () => !busy && spliceFiles(key, i, 1);
            }
        }
        note.textContent = "MAGI 音视频每段 2–30 秒，每类共 ≤ 60 秒";
        requestAnimationFrame(() => {
            if (!node.graph || node.flags?.collapsed) return;
            if (node.size[0] >= 330 && node.size[1] === height + 105) return;
            node.setSize([Math.max(330, node.size[0]), height + 105]);
            node.setDirtyCanvas(true, true);
        });
    }

    function restore() {
        clearTimeout(replaceTimer);
        // A workflow saved before the fix may still contain a bare files socket.
        const stale = node.inputs?.findIndex(i => i.name === "files" && i.type === "WZQ_MATERIAL_FILES");
        if (stale >= 0) node.removeInput(stale);
        raw = widget.value || "{}";
        try { state = parse(raw); }
        catch {
            state = parse("{}");
            render();
            note.textContent = "清单读取失败，请重新选择素材";
            return;
        }
        render();
    }
    node.addDOMWidget("wzq_material_panel", "div", host, {
        serialize:false, hideOnZoom:false,
        getMinHeight:() => height, getMaxHeight:() => height,
    });
    node._wzqMaterials = {restore, destroy() {
        clearTimeout(replaceTimer);
        dialog?.remove();
        dialog = null;
    }};
    restore();
}

app.registerExtension({
    name:"wzq.Materials",
    beforeRegisterNodeDef(nodeType, data) {
        if (data.name !== "WZQMaterials") return;
        const proto = nodeType.prototype;
        const created = proto.onNodeCreated;
        proto.onNodeCreated = function (...args) {
            const result = created?.apply(this, args);
            mountPanel(this);
            return result;
        };
        const configure = proto.onConfigure;
        const removed = proto.onRemoved;
        proto.onRemoved = function (...args) {
            this._wzqMaterials?.destroy();
            return removed?.apply(this, args);
        };
        proto.onConfigure = function (...args) {
            const result = configure?.apply(this, args);
            this._wzqMaterials?.restore();
            return result;
        };
    },
    nodeCreated(node) {
        if (node.comfyClass === "WZQMaterials") mountPanel(node);
    },
});

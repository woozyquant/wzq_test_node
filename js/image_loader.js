import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { createRegionEditor } from "./image_region.js";

const NODE_NAME = "WZQImageLoader";
const SPLIT_NODE_NAME = "WZQImageSplit8";
const EMPTY_OUTPUT_COLOR = "#777";
const MASK_MAX_EDGE = 512;
const CUSTOM_FOLDER_LABELS = { custom1: "自定义 1", custom2: "自定义 2" };
const customFolderRoots = new Map();
const customFolderButtonGroups = new Set();
let customFolderLoad;

function customFolderName(source) {
    const path = customFolderRoots.get(source);
    return path ? (path.split(/[\\/]+/).filter(Boolean).at(-1) || path) : CUSTOM_FOLDER_LABELS[source];
}

function updateCustomFolderButton(source, folderButton) {
    folderButton.textContent = customFolderName(source);
    folderButton.title = customFolderRoots.get(source) || `设置或浏览${CUSTOM_FOLDER_LABELS[source]}文件夹`;
}

function updateCustomFolder(source, path) {
    customFolderRoots.set(source, path);
    for (const buttons of customFolderButtonGroups) updateCustomFolderButton(source, buttons[source]);
}

function loadCustomFolders() {
    customFolderLoad ??= api.fetchApi("/wzq/image-loader/folder")
        .then(async (response) => {
            if (!response.ok) throw new Error("Failed to load custom folders");
            const folders = await response.json();
            for (const source of Object.keys(CUSTOM_FOLDER_LABELS)) {
                if (!customFolderRoots.has(source)) updateCustomFolder(source, folders[source] || "");
            }
        })
        .catch(() => { customFolderLoad = undefined; });
}

const widget = (node, name) => node.widgets?.find((item) => item.name === name);
const namesOf = (node) => String(widget(node, "image_list")?.value || "")
    .replace(/\r/g, "")
    .split("\n")
    .map((name) => name.trim())
    .filter(Boolean);

function refreshSplitOutputs(node) {
    const link = node.graph ? node.getInputLink(0) : null;
    const source = link && node.graph.getNodeById(link.origin_id);
    let count = node._wzqImageCount;
    if (!link) {
        count = 0;
    } else if (count == null && (source?.comfyClass || source?.type) === NODE_NAME) {
        count = link.origin_slot === 0 ? namesOf(source).length : 1;
    }

    const outputs = node.outputs || [];
    for (const [index, output] of outputs.entries()) {
        if (count != null && index >= count) {
            output.color_on = EMPTY_OUTPUT_COLOR;
            output.color_off = EMPTY_OUTPUT_COLOR;
        } else {
            if (output.color_on === EMPTY_OUTPUT_COLOR) delete output.color_on;
            if (output.color_off === EMPTY_OUTPUT_COLOR) delete output.color_off;
        }
    }

    // Nodes 2.0 draws its own HTML sockets, separate from LiteGraph's socket colors.
    if (node.graph && count != null && count < outputs.length) {
        if (!node._wzqOutputStyle) {
            node._wzqOutputStyle = document.createElement("style");
            document.head.appendChild(node._wzqOutputStyle);
        }
        const id = CSS.escape(String(node.id));
        node._wzqOutputStyle.textContent =
            `[data-node-type="${SPLIT_NODE_NAME}"][data-node-id="${id}"] .lg-slot--output:nth-child(n+${count + 1}) { filter:grayscale(1); opacity:.55; }`;
    } else {
        node._wzqOutputStyle?.remove();
        delete node._wzqOutputStyle;
    }
    node.setDirtyCanvas(true, false);
}

function refreshLoaderSplits(loader) {
    for (const split of loader.getOutputNodes(0) || []) {
        if ((split.comfyClass || split.type) !== SPLIT_NODE_NAME) continue;
        delete split._wzqImageCount;
        refreshSplitOutputs(split);
    }
}

function registerSplitOutputs(nodeType) {
    const proto = nodeType.prototype;
    const onAdded = proto.onAdded;
    proto.onAdded = function () {
        const result = onAdded?.apply(this, arguments);
        refreshSplitOutputs(this);
        return result;
    };
    const onConfigure = proto.onConfigure;
    proto.onConfigure = function () {
        const result = onConfigure?.apply(this, arguments);
        delete this._wzqImageCount;
        requestAnimationFrame(() => { if (this.graph) refreshSplitOutputs(this); });
        return result;
    };
    const onConnectionsChange = proto.onConnectionsChange;
    proto.onConnectionsChange = function (direction) {
        const result = onConnectionsChange?.apply(this, arguments);
        if (direction === 1) { // LiteGraph input connection
            delete this._wzqImageCount;
            refreshSplitOutputs(this);
        }
        return result;
    };
    const onExecuted = proto.onExecuted;
    proto.onExecuted = function (message) {
        const result = onExecuted?.apply(this, arguments);
        const count = message?.wzq_image_count?.[0];
        if (Number.isInteger(count) && count >= 0) {
            this._wzqImageCount = count;
            refreshSplitOutputs(this);
        }
        return result;
    };
    const onRemoved = proto.onRemoved;
    proto.onRemoved = function () {
        this._wzqOutputStyle?.remove();
        delete this._wzqOutputStyle;
        delete this._wzqImageCount;
        return onRemoved?.apply(this, arguments);
    };
}

function setWidget(node, name, value) {
    const item = widget(node, name);
    if (!item) return;
    item.value = value;
    item.callback?.(value);
    node.graph?.setDirtyCanvas(true, true);
}

function regionsOf(node) {
    try {
        return new Map(Object.entries(JSON.parse(widget(node, "crop_data")?.value || "{}"))
            .filter(([, rect]) => Array.isArray(rect) && rect.length === 4 && rect.every(Number.isSafeInteger)));
    } catch {
        return new Map();
    }
}

function saveRegions(node, regions) {
    setWidget(node, "crop_data", regions.size ? JSON.stringify(Object.fromEntries(regions)) : "");
}

function setNames(node, names) {
    if (widget(node, "upload_mode")?.value !== "replace") {
        const regions = regionsOf(node);
        const keep = new Set(names);
        for (const key of regions.keys()) if (!keep.has(key)) regions.delete(key);
        saveRegions(node, regions);
    }
    setWidget(node, "image_list", [...new Set(names.filter(Boolean))].join("\n"));
}

function annotated(name, source) {
    return source === "input" ? name : `${name} [${source}]`;
}

function splitAnnotated(value) {
    for (const source of ["input", "output", "temp", "wzq-original"]) {
        const suffix = ` [${source}]`;
        if (value.endsWith(suffix)) return { name: value.slice(0, -suffix.length), source };
    }
    return { name: value, source: "input" };
}

function previewUrl(name, fullSize = false) {
    return api.apiURL(`/wzq/image-loader/thumb?name=${encodeURIComponent(name)}${fullSize ? "&full=1" : ""}`);
}

function formatFileSize(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    let value = bytes / 1024;
    let unit = "KB";
    for (const largerUnit of ["MB", "GB", "TB"]) {
        if (value < 1024) break;
        value /= 1024;
        unit = largerUnit;
    }
    return `${value.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${unit}`;
}

function button(label, title = label) {
    const element = document.createElement("button");
    element.type = "button";
    element.textContent = label;
    element.title = title;
    element.style.cssText = "width:100%;padding:6px 3px;border:1px solid var(--border-color);border-radius:5px;background:var(--comfy-input-bg);color:var(--input-text);font-size:12px;line-height:1.25;cursor:pointer;white-space:nowrap;";
    element.onmouseenter = () => { element.style.filter = "brightness(1.2)"; };
    element.onmouseleave = () => { element.style.filter = ""; };
    return element;
}

function notify(message) {
    if (app.extensionManager?.toast?.add) {
        app.extensionManager.toast.add({ severity: "error", summary: "WZQ 图像加载器", detail: message, life: 5000 });
    } else {
        window.alert(message);
    }
}

async function uploadImages(files) {
    const uploaded = [];
    for (const file of files) {
        if (!file || (file.type && !file.type.startsWith("image/"))) continue;
        const body = new FormData();
        body.append("image", file, file.name);
        body.append("type", "input");
        const response = await api.fetchApi("/upload/image", { method: "POST", body });
        if (!response.ok) throw new Error(await response.text());
        const data = await response.json();
        if (data.name) uploaded.push(data.name);
    }
    return uploaded;
}

class ImageLoaderGallery {
    constructor(node) {
        this.node = node;
        this.selected = new Set();
        this.lastSelected = -1;
        this.savedMultiNames = this.readSavedMultiNames();
        this.maskEditing = false;
        this.maskTool = "brush";
        this.brushSize = 40;
        this.drawing = false;
        this.createUI();
        this.bindWidgets();
        this.render();
    }

    get isSingle() {
        return String(widget(this.node, "upload_mode")?.value || "append") === "replace";
    }

    createUI() {
        const root = document.createElement("div");
        root.className = "wzq-image-loader";
        root.tabIndex = 0;
        root.style.cssText = "width:100%;height:100%;min-height:300px;box-sizing:border-box;display:flex;gap:7px;padding:7px;overflow:hidden;background:#141414;border:1px solid var(--border-color);border-radius:6px;position:relative;user-select:none;";

        this.sidebar = document.createElement("div");
        this.sidebar.style.cssText = "box-sizing:border-box;flex:0 0 80px;min-height:0;display:flex;flex-direction:column;gap:6px;z-index:3;overflow:hidden auto;padding-inline-end:4px;scrollbar-width:thin;scrollbar-gutter:stable;";
        const sidebarButton = (label, title) => {
            const control = button(label, title);
            control.style.boxSizing = "border-box";
            control.style.flexShrink = "0";
            control.style.minHeight = "29px";
            return control;
        };
        this.uploadButton = sidebarButton("上传", "选择或拖入图片，也可在节点上按 Ctrl+V / ⌘V 粘贴");
        this.addButton = sidebarButton("添加", "从绝对路径添加图片");
        this.inputButton = sidebarButton(".input", "从 ComfyUI input 目录选择");
        this.outputButton = sidebarButton(".output", "从 ComfyUI output 目录选择");
        this.removeButton = sidebarButton("删除", "从当前列表移除选中图片");
        this.clearButton = sidebarButton("清空", "清空当前列表");
        this.customFolderButtons = {};
        for (const source of Object.keys(CUSTOM_FOLDER_LABELS)) {
            const folderButton = sidebarButton("");
            folderButton.style.overflow = "hidden";
            folderButton.style.textOverflow = "ellipsis";
            folderButton.onclick = () => this.openFolder(source);
            updateCustomFolderButton(source, folderButton);
            this.customFolderButtons[source] = folderButton;
        }
        customFolderButtonGroups.add(this.customFolderButtons);
        loadCustomFolders();
        this.sidebar.append(this.uploadButton, this.addButton, this.inputButton, this.outputButton, ...Object.values(this.customFolderButtons), this.removeButton, this.clearButton);

        this.maskGroup = document.createElement("div");
        this.maskGroup.style.cssText = "display:none;flex-shrink:0;flex-direction:column;gap:5px;margin-top:4px;";
        this.maskToggle = sidebarButton("遮罩:关", "开启遮罩绘制");
        this.brushButton = sidebarButton("画笔");
        this.eraserButton = sidebarButton("橡皮");
        this.invertButton = sidebarButton("反相");
        this.maskClearButton = sidebarButton("清遮罩");
        this.brushRange = document.createElement("input");
        this.brushRange.type = "range";
        this.brushRange.style.cssText = "width:100%;min-width:0;margin-inline:0;";
        this.brushRange.min = "1";
        this.brushRange.max = "300";
        this.brushRange.value = String(this.brushSize);
        this.brushRange.title = "画笔大小";
        for (const item of [this.maskToggle, this.brushRange, this.brushButton, this.eraserButton, this.invertButton, this.maskClearButton]) {
            this.maskGroup.appendChild(item);
        }
        this.sidebar.appendChild(this.maskGroup);

        const spacer = document.createElement("div");
        spacer.style.flex = "1";
        this.sidebar.appendChild(spacer);
        this.uploadModeButton = sidebarButton("多图", "切换单图/多图加载");
        this.outputModeButton = sidebarButton("批次", "切换批次/列表输出");
        this.sidebar.append(this.uploadModeButton, this.outputModeButton);

        this.stage = document.createElement("div");
        this.stage.style.cssText = "min-width:0;min-height:0;flex:1;position:relative;overflow:auto;background:#222;border:1px solid #444;border-radius:4px;";
        this.grid = document.createElement("div");
        this.grid.style.cssText = "display:grid;grid-template-columns:repeat(auto-fill,144px);grid-auto-rows:144px;justify-content:start;align-content:start;gap:4px;padding:4px;box-sizing:border-box;min-height:100%;";
        this.grid.addEventListener("dragover", (event) => {
            if (this.dragFrom == null) return;
            event.preventDefault();
            event.stopPropagation();
            event.dataTransfer.dropEffect = "move";
            if (!event.target.closest("[data-wzq-sort-card]")) {
                this.dragInsert = namesOf(this.node).length;
                this.clearDropMarkers();
            }
        });
        this.grid.addEventListener("drop", (event) => {
            if (this.dragFrom == null || event.target.closest("[data-wzq-sort-card]")) return;
            event.preventDefault();
            event.stopPropagation();
            this.commitSort(namesOf(this.node).length);
        });
        this.single = document.createElement("div");
        this.single.style.cssText = "display:none;position:absolute;inset:0;overflow:hidden;background:#222;";
        this.singleImage = document.createElement("img");
        this.singleImage.draggable = false;
        this.singleImage.style.cssText = "position:absolute;object-fit:contain;pointer-events:none;";
        this.maskCanvas = document.createElement("canvas");
        this.maskCanvas.style.cssText = "position:absolute;opacity:.55;touch-action:none;cursor:crosshair;display:none;";
        this.single.append(this.singleImage, this.maskCanvas);
        this.stage.append(this.grid, this.single);
        root.append(this.sidebar, this.stage);
        this.root = root;

        this.node.addDOMWidget("wzq_image_gallery", "div", root, {
            serialize: false,
            getMinHeight: () => 300,
        });

        this.uploadButton.onclick = () => this.openUpload();
        this.addButton.onclick = () => this.addFromPath();
        this.inputButton.onclick = () => this.openFolder("input");
        this.outputButton.onclick = () => this.openFolder("output");
        this.removeButton.onclick = () => this.removeSelected();
        this.clearButton.onclick = () => { setNames(this.node, []); this.selected.clear(); this.render(); };
        this.uploadModeButton.onclick = () => this.toggleUploadMode();
        this.outputModeButton.onclick = () => this.toggleOutputMode();
        this.maskToggle.onclick = () => { this.maskEditing = !this.maskEditing; this.updateControls(); };
        this.brushButton.onclick = () => { this.maskTool = "brush"; this.updateControls(); };
        this.eraserButton.onclick = () => { this.maskTool = "eraser"; this.updateControls(); };
        this.invertButton.onclick = () => this.invertMask();
        this.maskClearButton.onclick = () => this.clearMask();
        this.brushRange.oninput = () => { this.brushSize = Number(this.brushRange.value) || 1; };
        this.singleImage.onload = () => this.layoutSingle(true);
        this.stageResize = new ResizeObserver(() => this.layoutSingle(false));
        this.stageResize.observe(this.stage);
        this.bindMaskDrawing();
        this.bindDrop();
        this.bindPaste();
        this.bindCanvasWheel();
    }

    bindWidgets() {
        for (const name of ["image_list", "index", "batch_mode", "upload_mode"]) {
            const item = widget(this.node, name);
            if (!item) continue;
            const original = item.callback;
            item.callback = (value) => {
                original?.call(item, value);
                if (name === "index" && !this.isSingle) {
                    this.updateMultiSelection();
                    this.updateControls();
                } else {
                    this.render();
                }
                if (name === "image_list") refreshLoaderSplits(this.node);
            };
        }
    }

    bindDrop() {
        this.root.addEventListener("dragover", (event) => {
            event.preventDefault();
            event.dataTransfer.dropEffect = "copy";
        });
        this.root.addEventListener("drop", async (event) => {
            event.preventDefault();
            event.stopPropagation();
            const files = [...(event.dataTransfer?.files || [])];
            if (files.length) await this.addUploaded(files);
        });
    }

    bindPaste() {
        this.pasteHandler = (event) => {
            if (event.defaultPrevented || !event.clipboardData || !this.root.isConnected) return;
            const path = event.composedPath();
            if (path.some((element) => element.isContentEditable || element.matches?.("input, textarea"))) return;

            const hovered = document.querySelector(".wzq-image-loader:hover");
            if (hovered ? hovered !== this.root : !path.includes(this.root)) return;

            const clipboard = event.clipboardData;
            const isImage = (file) => file?.type.startsWith("image/");
            let images = Array.from(clipboard.files || []).filter(isImage);
            if (!images.length) {
                images = Array.from(clipboard.items || [])
                    .filter((item) => item.kind === "file")
                    .map((item) => item.getAsFile())
                    .filter(isImage);
            }
            if (!images.length) return;

            event.preventDefault();
            event.stopImmediatePropagation();
            this.addUploaded(this.isSingle ? images.slice(0, 1) : images);
        };
        window.addEventListener("paste", this.pasteHandler, true);
    }

    bindCanvasWheel() {
        this.canvasWheelHandler = (event) => {
            const canvas = app.canvas?.canvas;
            if (!canvas || event.target === canvas) return;
            if (this.sidebar.contains(event.target) && this.sidebar.scrollHeight > this.sidebar.clientHeight) {
                event.stopPropagation();
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            canvas.dispatchEvent(new WheelEvent("wheel", {
                deltaX: event.deltaX,
                deltaY: event.deltaY,
                deltaZ: event.deltaZ,
                deltaMode: event.deltaMode,
                clientX: event.clientX,
                clientY: event.clientY,
                ctrlKey: event.ctrlKey,
                shiftKey: event.shiftKey,
                altKey: event.altKey,
                metaKey: event.metaKey,
                bubbles: true,
                cancelable: true,
            }));
        };
        this.root.addEventListener("wheel", this.canvasWheelHandler, { passive: false });
        requestAnimationFrame(() => {
            const parent = this.root.parentElement;
            if (!parent || parent === this.root) return;
            this.wheelParent = parent;
            parent.addEventListener("wheel", this.canvasWheelHandler, { passive: false });
        });
    }

    readSavedMultiNames() {
        const value = this.node.properties?.wzq_image_loader_multi_list;
        return String(value || "")
            .replace(/\r/g, "")
            .split("\n")
            .map((name) => name.trim())
            .filter(Boolean);
    }

    hasSavedMultiNames() {
        return Object.prototype.hasOwnProperty.call(
            this.node.properties || {},
            "wzq_image_loader_multi_list",
        );
    }

    saveMultiNames(names) {
        this.savedMultiNames = [...new Set((names || []).filter(Boolean))];
        this.node.properties ||= {};
        this.node.properties.wzq_image_loader_multi_list = this.savedMultiNames.join("\n");
    }

    openUpload() {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = "image/*";
        input.multiple = !this.isSingle;
        input.onchange = async () => this.addUploaded([...input.files]);
        input.click();
    }

    async addUploaded(files) {
        try {
            const uploaded = await uploadImages(files);
            this.addImages(uploaded);
        } catch (error) {
            notify(`上传失败：${error.message || error}`);
        }
    }

    async addFromPath() {
        const path = window.prompt("粘贴图片在 ComfyUI 服务端上的绝对路径");
        if (path === null || !path.trim()) return;
        this.addButton.disabled = true;
        try {
            const response = await api.fetchApi("/wzq/image-loader/add", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ path }),
            });
            const result = await response.json();
            if (!response.ok) throw new Error(result.error || response.statusText);
            if (this.isSingle) this.toggleUploadMode();
            this.addImages([result.reference]);
        } catch (error) {
            notify(`添加失败：${error.message || error}`);
        } finally {
            this.addButton.disabled = false;
        }
    }

    addImages(images) {
        if (!images.length) return;
        const existing = new Set(this.isSingle ? [] : namesOf(this.node));
        const incoming = this.isSingle ? images.slice(0, 1) : images;
        const names = [...new Set([...existing, ...incoming])];
        const firstAdded = incoming.find((name) => !existing.has(name)) ?? incoming[0];
        const index = names.indexOf(firstAdded);
        setNames(this.node, names);
        setWidget(this.node, "index", index);
        this.selected = new Set([index]);
        this.lastSelected = index;
        this.clearMask();
        this.render();
    }

    async openFolder(source) {
        const customLabel = CUSTOM_FOLDER_LABELS[source];
        const sourceLabel = customLabel || `.${source}`;
        const referenceFor = (file) => file.reference || annotated(file.name, source);
        const selectionKeyFor = (file) => customLabel ? referenceFor(file) : file.name;
        let files = [];
        let folders = [];
        let currentFolder = "";
        let parentFolder = "";
        let rootPath = "";
        let unavailable = false;
        const fetchFolder = async (folder = "") => {
            const response = await api.fetchApi(
                `/wzq/image-loader/files?source=${source}&folder=${encodeURIComponent(folder)}`,
            );
            if (!response.ok) throw new Error(await response.text());
            const data = await response.json();
            files = Array.isArray(data.files) ? data.files : [];
            folders = Array.isArray(data.folders) ? data.folders : [];
            currentFolder = String(data.folder || "");
            parentFolder = String(data.parent || "");
            rootPath = data.root || "";
            unavailable = Boolean(data.unavailable);
        };
        try {
            await fetchFolder("");
            if (customLabel) updateCustomFolder(source, rootPath);
        } catch (error) {
            notify(`读取 ${sourceLabel} 目录失败：${error.message || error}`);
            return;
        }

        const overlay = document.createElement("div");
        overlay.style.cssText = "position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,.68);display:flex;align-items:center;justify-content:center;padding:24px;";
        const dialog = document.createElement("div");
        dialog.style.cssText = "width:min(1100px,92vw);height:min(760px,86vh);display:flex;flex-direction:column;background:var(--comfy-menu-bg);border:1px solid var(--border-color);border-radius:8px;overflow:hidden;color:var(--input-text);";
        const header = document.createElement("div");
        header.style.cssText = "display:flex;gap:10px;align-items:center;padding:10px 12px;border-bottom:1px solid var(--border-color);";
        const title = document.createElement("strong");
        title.textContent = `从 ${customLabel ? customFolderName(source) : sourceLabel} 选择`;
        title.style.cssText = "min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
        header.appendChild(title);
        const configure = button("设置路径", "设置 ComfyUI 服务端上的文件夹路径");
        configure.style.width = "auto";
        if (customLabel) header.appendChild(configure);
        const backButton = button("← 上级", "返回上级文件夹");
        backButton.style.width = "auto";
        const pathLabel = document.createElement("div");
        pathLabel.style.cssText = "max-width:380px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--descrip-text);font-size:12px;";
        header.append(backButton, pathLabel);
        const search = document.createElement("input");
        search.placeholder = "搜索文件名...";
        search.style.cssText = "margin-left:auto;width:240px;padding:6px 9px;background:var(--comfy-input-bg);color:var(--input-text);border:1px solid var(--border-color);border-radius:5px;";
        header.appendChild(search);
        const gallery = document.createElement("div");
        gallery.style.cssText = "flex:1;min-height:0;overflow:auto;position:relative;";
        const virtualContent = document.createElement("div");
        virtualContent.style.cssText = "position:relative;width:100%;min-height:100%;";
        gallery.appendChild(virtualContent);
        const footer = document.createElement("div");
        footer.style.cssText = "display:flex;gap:8px;align-items:center;padding:9px 12px;border-top:1px solid var(--border-color);";
        const selection = new Set();
        const visibleFileCards = new Map();
        const count = document.createElement("span");
        count.style.marginRight = "auto";
        const allButton = button("全选");
        const noneButton = button("取消选择");
        const diskDelete = button("删除文件", "从磁盘永久删除选中文件");
        const cancel = button("取消");
        const confirm = button("添加");
        for (const item of [allButton, noneButton, diskDelete, cancel, confirm]) item.style.width = "auto";
        footer.append(count, allButton, noneButton);
        if (!customLabel) footer.appendChild(diskDelete);
        footer.append(cancel, confirm);
        dialog.append(header, gallery, footer);
        overlay.appendChild(dialog);
        document.body.appendChild(overlay);

        const searchValue = () => search.value.trim().toLowerCase();
        const visibleFiles = () => files.filter((file) => String(file.display_name || file.name).toLowerCase().includes(searchValue()));
        const visibleFolders = () => folders.filter((folder) => folder.name.toLowerCase().includes(searchValue()));
        const updatePath = () => {
            const displayedPath = [rootPath || sourceLabel, currentFolder].filter(Boolean).join("/");
            pathLabel.textContent = unavailable ? (rootPath ? "文件夹不可用" : "请先设置文件夹路径") : displayedPath;
            pathLabel.title = displayedPath;
            backButton.disabled = !currentFolder;
            backButton.style.opacity = currentFolder ? "1" : ".4";
            backButton.style.cursor = currentFolder ? "pointer" : "default";
        };
        const updateCount = () => {
            count.textContent = `已选择 ${selection.size} 张 / 当前目录 ${files.length} 张，${folders.length} 个文件夹`;
        };
        const updateSelection = () => {
            for (const [key, card] of visibleFileCards) {
                card.style.borderColor = selection.has(key) ? "#69ce6d" : "#555";
            }
            updateCount();
        };
        const CARD_SIZE = 160;
        const CARD_GAP = 6;
        const GRID_PADDING = 8;
        const OVERSCAN_ROWS = 2;
        let filteredItems = [];
        let galleryRenderRaf = null;

        const positionCard = (card, index, columns) => {
            const column = index % columns;
            const row = Math.floor(index / columns);
            card.style.position = "absolute";
            card.style.left = `${GRID_PADDING + column * (CARD_SIZE + CARD_GAP)}px`;
            card.style.top = `${GRID_PADDING + row * (CARD_SIZE + CARD_GAP)}px`;
            card.style.width = `${CARD_SIZE}px`;
            card.style.height = `${CARD_SIZE}px`;
            card.style.boxSizing = "border-box";
        };

        const createFolderCard = (folder) => {
            const card = document.createElement("div");
            card.style.cssText = "overflow:hidden;background:#303030;border:2px solid #555;border-radius:5px;cursor:pointer;display:flex;align-items:center;justify-content:center;transition:filter .12s ease;";
            const icon = document.createElement("div");
            icon.textContent = "📁";
            icon.style.cssText = "font-size:72px;line-height:1;transform:translateY(-5px);";
            const label = document.createElement("div");
            label.textContent = folder.name;
            label.title = folder.path;
            label.style.cssText = "position:absolute;left:0;right:0;bottom:0;padding:5px 6px;background:rgba(0,0,0,.72);font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:center;";
            card.append(icon, label);
            card.onmouseenter = () => { card.style.filter = "brightness(1.15)"; };
            card.onmouseleave = () => { card.style.filter = ""; };
            card.onclick = async () => {
                try {
                    await fetchFolder(folder.path);
                    search.value = "";
                    rebuildItems();
                    updatePath();
                    updateCount();
                } catch (error) {
                    notify(`读取文件夹失败：${error.message || error}`);
                }
            };
            return card;
        };

        const createFileCard = (file) => {
            const selectionKey = selectionKeyFor(file);
            const card = document.createElement("div");
            card.style.cssText = `overflow:hidden;background:#333;border:2px solid ${selection.has(selectionKey) ? "#69ce6d" : "#555"};border-radius:5px;cursor:pointer;transition:filter .12s ease;`;
            card.title = file.name;
            visibleFileCards.set(selectionKey, card);
            const image = document.createElement("img");
            image.loading = "lazy";
            image.draggable = false;
            image.src = previewUrl(referenceFor(file));
            image.style.cssText = "width:100%;height:100%;object-fit:contain;display:block;pointer-events:none;";
            const label = document.createElement("div");
            label.textContent = file.display_name || file.name.split("/").pop();
            label.style.cssText = "position:absolute;left:0;right:0;bottom:0;padding:4px 6px;background:rgba(0,0,0,.72);font-size:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;pointer-events:none;";
            card.append(image, label);
            card.onmouseenter = () => { card.style.filter = "brightness(1.15)"; };
            card.onmouseleave = () => { card.style.filter = ""; };
            card.onclick = () => {
                if (this.isSingle) selection.clear();
                selection.has(selectionKey) ? selection.delete(selectionKey) : selection.add(selectionKey);
                updateSelection();
            };
            card.ondblclick = (event) => {
                event.preventDefault();
                event.stopPropagation();
                if (this.isSingle) selection.clear();
                selection.add(selectionKey);
                confirmSelection();
            };
            return card;
        };

        const renderFiles = () => {
            galleryRenderRaf = null;
            visibleFileCards.clear();
            const availableWidth = Math.max(CARD_SIZE, gallery.clientWidth - GRID_PADDING * 2);
            const columns = Math.max(1, Math.floor((availableWidth + CARD_GAP) / (CARD_SIZE + CARD_GAP)));
            const rowHeight = CARD_SIZE + CARD_GAP;
            const totalRows = Math.ceil(filteredItems.length / columns);
            const contentHeight = GRID_PADDING * 2 + Math.max(0, totalRows * rowHeight - CARD_GAP);
            virtualContent.style.height = `${Math.max(gallery.clientHeight, contentHeight)}px`;

            const startRow = Math.max(0, Math.floor((gallery.scrollTop - GRID_PADDING) / rowHeight) - OVERSCAN_ROWS);
            const visibleRows = Math.ceil(gallery.clientHeight / rowHeight) + OVERSCAN_ROWS * 2;
            const startIndex = Math.min(filteredItems.length, startRow * columns);
            const endIndex = Math.min(filteredItems.length, (startRow + visibleRows) * columns);
            const fragment = document.createDocumentFragment();
            for (let index = startIndex; index < endIndex; index++) {
                const item = filteredItems[index];
                const card = item.kind === "folder"
                    ? createFolderCard(item.value)
                    : createFileCard(item.value);
                positionCard(card, index, columns);
                fragment.appendChild(card);
            }
            virtualContent.replaceChildren(fragment);
        };

        const scheduleRender = () => {
            if (galleryRenderRaf != null) return;
            galleryRenderRaf = requestAnimationFrame(renderFiles);
        };

        const rebuildItems = (resetScroll = true) => {
            filteredItems = [
                ...visibleFolders().map((value) => ({ kind: "folder", value })),
                ...visibleFiles().map((value) => ({ kind: "file", value })),
            ];
            if (resetScroll) gallery.scrollTop = 0;
            renderFiles();
        };

        gallery.addEventListener("scroll", scheduleRender, { passive: true });
        const galleryResizeObserver = new ResizeObserver(scheduleRender);
        galleryResizeObserver.observe(gallery);
        const closeDialog = () => {
            galleryResizeObserver.disconnect();
            if (galleryRenderRaf != null) cancelAnimationFrame(galleryRenderRaf);
            overlay.remove();
        };
        configure.onclick = async () => {
            const path = window.prompt(`输入 ${sourceLabel} 的绝对路径（ComfyUI 服务端）`, rootPath);
            if (path === null) return;
            configure.disabled = true;
            try {
                const response = await api.fetchApi("/wzq/image-loader/folder", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ source, path }),
                });
                const result = await response.json();
                if (!response.ok) throw new Error(result.error);
                updateCustomFolder(source, result.root);
                if (overlay.isConnected) {
                    closeDialog();
                    await this.openFolder(source);
                }
            } catch (error) {
                notify(`设置文件夹失败：${error.message || error}`);
            } finally {
                configure.disabled = false;
            }
        };
        search.oninput = () => rebuildItems();
        backButton.onclick = async () => {
            if (!currentFolder) return;
            try {
                await fetchFolder(parentFolder);
                search.value = "";
                rebuildItems();
                updatePath();
                updateCount();
            } catch (error) {
                notify(`读取上级文件夹失败：${error.message || error}`);
            }
        };
        allButton.onclick = () => {
            for (const file of visibleFiles()) selection.add(selectionKeyFor(file));
            updateSelection();
        };
        noneButton.onclick = () => { selection.clear(); updateSelection(); };
        cancel.onclick = closeDialog;
        overlay.onclick = (event) => { if (event.target === overlay) closeDialog(); };
        const confirmSelection = () => {
            const chosen = [...selection].map((name) => customLabel ? name : annotated(name, source));
            closeDialog();
            this.addImages(chosen);
        };
        confirm.onclick = confirmSelection;
        diskDelete.onclick = async () => {
            if (!selection.size || !window.confirm(`确定从磁盘删除 ${selection.size} 个文件吗？此操作不可撤销。`)) return;
            try {
                const response = await api.fetchApi("/wzq/image-loader/delete", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ source, files: [...selection] }),
                });
                const result = await response.json();
                const deleted = new Set(result.deleted || []);
                files = files.filter((file) => !deleted.has(file.name));
                for (const name of deleted) selection.delete(name);
                rebuildItems(false);
                updateCount();
                if (result.errors?.length) notify(result.errors.join("\n"));
            } catch (error) {
                notify(`删除失败：${error.message || error}`);
            }
        };
        rebuildItems();
        updatePath();
        updateCount();
    }

    removeSelected() {
        const names = namesOf(this.node);
        if (!names.length) return;
        const indexes = this.selected.size ? this.selected : new Set([Number(widget(this.node, "index")?.value) || 0]);
        const remaining = names.filter((_, index) => !indexes.has(index));
        setNames(this.node, remaining);
        setWidget(this.node, "index", Math.min(Number(widget(this.node, "index")?.value) || 0, Math.max(0, remaining.length - 1)));
        this.selected.clear();
        this.clearMask();
        this.render();
    }

    toggleUploadMode() {
        const enteringSingle = !this.isSingle;
        if (enteringSingle) {
            const names = namesOf(this.node);
            const currentIndex = Math.max(0, Math.min(
                Number(widget(this.node, "index")?.value) || 0,
                Math.max(0, names.length - 1),
            ));
            this.saveMultiNames(names);
            this.node.properties.wzq_image_loader_multi_batch_mode = Boolean(widget(this.node, "batch_mode")?.value);
            setWidget(this.node, "upload_mode", "replace");
            setNames(this.node, names.length ? [names[currentIndex]] : []);
            setWidget(this.node, "index", 0);
            setWidget(this.node, "batch_mode", false);
            this.selected = new Set([0]);
        } else {
            const hasSaved = this.hasSavedMultiNames();
            const saved = this.savedMultiNames.length ? this.savedMultiNames : this.readSavedMultiNames();
            const currentSingleNames = namesOf(this.node);
            const currentSingleIndex = Math.max(0, Math.min(
                Number(widget(this.node, "index")?.value) || 0,
                Math.max(0, currentSingleNames.length - 1),
            ));
            const currentSingleName = currentSingleNames[currentSingleIndex] || "";
            const restored = hasSaved ? [...saved] : [...currentSingleNames];
            let selectedIndex = currentSingleName ? restored.indexOf(currentSingleName) : 0;
            if (currentSingleName && selectedIndex < 0) {
                selectedIndex = restored.length;
                restored.push(currentSingleName);
            }
            selectedIndex = Math.max(0, Math.min(selectedIndex, Math.max(0, restored.length - 1)));
            setWidget(this.node, "upload_mode", "append");
            setNames(this.node, restored);
            this.saveMultiNames(restored);
            if (Object.prototype.hasOwnProperty.call(this.node.properties || {}, "wzq_image_loader_multi_batch_mode")) {
                setWidget(this.node, "batch_mode", Boolean(this.node.properties.wzq_image_loader_multi_batch_mode));
            }
            setWidget(this.node, "index", selectedIndex);
            this.selected = restored.length ? new Set([selectedIndex]) : new Set();
            this.lastSelected = restored.length ? selectedIndex : -1;
            this.maskEditing = false;
        }
        this.clearMask();
        this.render();
    }

    toggleOutputMode() {
        if (this.isSingle || namesOf(this.node).length <= 1) return;
        setWidget(this.node, "batch_mode", !Boolean(widget(this.node, "batch_mode")?.value));
        this.updateControls();
    }

    render() {
        const names = namesOf(this.node);
        let current = Number(widget(this.node, "index")?.value) || 0;
        current = Math.max(0, Math.min(current, Math.max(0, names.length - 1)));
        if (this.isSingle) {
            this.grid.style.display = "none";
            this.single.style.display = "block";
            const source = names[current] || "";
            if (source && this.singleImage.dataset.name !== source) {
                this.singleImage.dataset.name = source;
                this.singleImage.src = previewUrl(source, true);
            } else if (!source) {
                this.singleImage.removeAttribute("src");
                this.singleImage.dataset.name = "";
                this.clearMask();
            }
        } else {
            this.single.style.display = "none";
            this.grid.style.display = "grid";
            this.grid.replaceChildren();
            const regions = regionsOf(this.node);
            const numberWidth = String(names.length).length;
            names.forEach((name, index) => {
                const card = document.createElement("div");
                card.style.cssText = "position:relative;min-width:0;min-height:100px;overflow:hidden;background:#3a3a3a;border:2px solid #555;border-radius:3px;cursor:grab;transition:filter .12s ease;";
                card.dataset.wzqSortCard = "1";
                card.draggable = true;
                const image = document.createElement("img");
                image.loading = "lazy";
                image.draggable = false;
                const region = regions.get(name);
                image.src = previewUrl(name) + (region ? "&crop=" + region.join(",") : "");
                image.style.cssText = "width:100%;height:100%;object-fit:contain;display:block;";
                const label = document.createElement("div");
                label.title = name;
                label.style.cssText = `position:absolute;left:0;right:0;bottom:0;padding:3px 5px;background:rgba(0,0,0,.62);color:#eee;font-size:9px;display:grid;grid-template-columns:${numberWidth}ch minmax(0,1fr);gap:5px;white-space:nowrap;`;
                const number = document.createElement("span");
                number.textContent = String(index + 1);
                number.style.cssText = "text-align:left;font-variant-numeric:tabular-nums;";
                const filename = document.createElement("span");
                filename.textContent = splitAnnotated(name).name.split("/").pop();
                filename.style.cssText = "text-align:center;overflow:hidden;text-overflow:ellipsis;";
                label.append(number, filename);
                card.append(image, label);
                card.addEventListener("mouseenter", () => {
                    if (this.dragFrom == null) card.style.filter = "brightness(1.15)";
                });
                card.addEventListener("mouseleave", () => {
                    card.style.filter = "";
                });
                card.onclick = (event) => {
                    if (this.suppressCardClick) return;
                    this.selectCard(event, index, names.length);
                };
                card.ondblclick = (event) => {
                    if (this.suppressCardClick) return;
                    event.preventDefault();
                    event.stopPropagation();
                    this.openImagePreview(name, filename.textContent);
                };
                card.addEventListener("dragstart", (event) => this.beginSort(event, card, index));
                card.addEventListener("dragover", (event) => this.updateSortTarget(event, card, index));
                card.addEventListener("drop", (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    this.commitSort(this.dragInsert ?? index);
                });
                card.addEventListener("dragend", () => this.endSort());
                this.grid.appendChild(card);
            });
            this.updateMultiSelection();
        }
        this.updateControls();
    }

    updateMultiSelection() {
        const cards = this.grid.children;
        const current = Math.max(0, Math.min(Number(widget(this.node, "index")?.value) || 0, cards.length - 1));
        const selectedColor = widget(this.node, "batch_mode")?.value ? "#69ce6d" : "#6699ff";
        for (let index = 0; index < cards.length; index++) {
            const selected = this.selected.has(index) || (!this.selected.size && index === current);
            cards[index].style.borderColor = selected ? selectedColor : "#555";
        }
    }

    selectCard(event, index, count) {
        if (event.shiftKey && this.lastSelected >= 0) {
            const start = Math.min(this.lastSelected, index);
            const end = Math.max(this.lastSelected, index);
            if (!event.ctrlKey) this.selected.clear();
            for (let item = start; item <= end; item++) this.selected.add(item);
        } else if (event.ctrlKey || event.metaKey) {
            this.selected.has(index) ? this.selected.delete(index) : this.selected.add(index);
        } else {
            this.selected = new Set([index]);
        }
        this.lastSelected = Math.max(0, Math.min(index, count - 1));
        const firstSelected = this.selected.size
            ? Math.min(...this.selected)
            : 0;
        setWidget(this.node, "index", firstSelected);
    }

    openImagePreview(name, filename) {
        if (this.previewDialog?.open) return;

        const dialog = document.createElement("dialog");
        dialog.setAttribute("aria-label", filename);
        dialog.style.cssText = "position:fixed;inset:0;margin:auto;box-sizing:border-box;width:min(90vw,1400px);height:88dvh;padding:0;overflow:hidden;background:#181818;color:#eee;border:1px solid #555;border-radius:8px;";
        const layout = document.createElement("div");
        layout.style.cssText = "height:100%;display:grid;grid-template-rows:auto minmax(0,1fr);";
        const header = document.createElement("div");
        header.style.cssText = "display:flex;align-items:center;gap:12px;padding:6px 10px;background:#252525;";
        const title = document.createElement("span");
        title.textContent = filename;
        title.title = name;
        title.style.cssText = "flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;";
        const dimensions = document.createElement("span");
        dimensions.textContent = "— × — px";
        dimensions.title = "图片尺寸";
        dimensions.style.cssText = "color:#ccc;white-space:nowrap;";
        const fileSize = document.createElement("span");
        fileSize.textContent = "— B";
        fileSize.title = "原文件大小";
        fileSize.style.cssText = "color:#ccc;white-space:nowrap;";
        const close = button("关闭", "关闭预览（Esc）");
        close.style.cssText += ";width:auto;padding-inline:10px;";
        close.autofocus = true;
        close.onclick = () => dialog.close();
        const crop = button("区域选择", "拖动框选区域，关闭预览时保存");
        crop.style.cssText += ";width:auto;padding-inline:10px;";
        crop.disabled = true;
        header.append(title, dimensions, fileSize, crop, close);

        const viewport = document.createElement("div");
        viewport.style.cssText = "position:relative;display:grid;place-items:center;overflow:hidden;user-select:none;touch-action:none;";
        const image = document.createElement("img");
        image.alt = filename;
        image.draggable = false;
        image.hidden = true;
        image.style.cssText = "position:absolute;inset:0;width:100%;height:100%;max-width:none;max-height:none;object-fit:contain;transform-origin:0 0;pointer-events:none;";
        const status = document.createElement("span");
        status.setAttribute("role", "status");
        status.textContent = "正在加载图片…";
        image.onload = () => {
            dimensions.textContent = `${image.naturalWidth} × ${image.naturalHeight} px`;
            status.hidden = true;
            image.hidden = false;
            crop.disabled = false;
            viewport.style.cursor = "grab";
        };
        image.onerror = () => { status.textContent = "图片加载失败"; };

        let scale = 1;
        let x = 0;
        let y = 0;
        let drag;
        const transform = () => { image.style.transform = `translate(${x}px, ${y}px) scale(${scale})`; };
        viewport.addEventListener("wheel", (event) => {
            event.preventDefault();
            event.stopPropagation();
            if (image.hidden) return;
            const bounds = viewport.getBoundingClientRect();
            const delta = event.deltaY * ([1, 16, bounds.height][event.deltaMode] || 1);
            const nextScale = Math.max(0.1, Math.min(16, scale * Math.exp(-delta * 0.002)));
            const ratio = nextScale / scale;
            const cursorX = event.clientX - bounds.left;
            const cursorY = event.clientY - bounds.top;
            x = cursorX - (cursorX - x) * ratio;
            y = cursorY - (cursorY - y) * ratio;
            scale = nextScale;
            transform();
        }, { passive: false });
        viewport.onpointerdown = (event) => {
            if (event.button !== 0 || image.hidden || drag) return;
            viewport.setPointerCapture(event.pointerId);
            drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
            viewport.style.cursor = "grabbing";
        };
        viewport.onpointermove = (event) => {
            if (event.pointerId !== drag?.id) return;
            x += event.clientX - drag.x;
            y += event.clientY - drag.y;
            drag.x = event.clientX;
            drag.y = event.clientY;
            transform();
        };
        viewport.onlostpointercapture = (event) => {
            if (event.pointerId !== drag?.id) return;
            drag = undefined;
            viewport.style.cursor = "grab";
        };

        let editor;
        crop.onclick = () => {
            if (!editor) {
                const rect = regionsOf(this.node).get(name);
                const [x,y,w,h] = rect || [];
                const valid = x >= 0 && y >= 0 && w > 0 && h > 0 &&
                    x+w <= image.naturalWidth && y+h <= image.naturalHeight;
                editor = createRegionEditor(image, valid ? rect : null);
                layout.append(editor.root);
            }
            const editing = viewport.style.display !== "none";
            viewport.style.display = editing ? "none" : "grid";
            editor.root.style.display = editing ? "grid" : "none";
            crop.textContent = editing ? "完成选择" : "区域选择";
        };
        viewport.append(image, status);
        layout.append(header, viewport);
        dialog.append(layout);
        dialog.addEventListener("close", () => {
            dialog.remove();
            if (this.previewDialog === dialog) this.previewDialog = null;
            if (editor && namesOf(this.node).includes(name)) {
                const regions = regionsOf(this.node);
                if (editor.region) regions.set(name, editor.region);
                else regions.delete(name);
                saveRegions(this.node, regions);
                this.render();
            }
        }, { once: true });
        this.previewDialog = dialog;
        document.body.appendChild(dialog);
        dialog.showModal();
        image.src = previewUrl(name, true);
        api.fetchApi(`/wzq/image-loader/thumb?name=${encodeURIComponent(name)}&info=1`)
            .then(async (response) => {
                if (!response.ok) return;
                const { size } = await response.json();
                if (!dialog.open || !Number.isSafeInteger(size) || size < 0) return;
                fileSize.textContent = formatFileSize(size);
                fileSize.title = `原文件大小 ${size.toLocaleString()} B`;
            })
            .catch(() => {});
    }

    beginSort(event, card, index) {
        if (this.isSingle) {
            event.preventDefault();
            return;
        }
        this.dragFrom = index;
        this.dragInsert = index;
        this.dragCommitted = false;
        this.selected = new Set([index]);
        this.lastSelected = index;
        card.style.opacity = ".35";
        card.style.borderColor = "#ffd75a";
        card.style.cursor = "grabbing";
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", String(index));

        const rect = card.getBoundingClientRect();
        const ghost = card.cloneNode(true);
        ghost.style.cssText += `;position:fixed;left:-10000px;top:-10000px;width:${rect.width}px;height:${rect.height}px;opacity:.92;box-shadow:0 10px 28px rgba(0,0,0,.65);pointer-events:none;`;
        document.body.appendChild(ghost);
        event.dataTransfer.setDragImage(ghost, rect.width / 2, rect.height / 2);
        setTimeout(() => ghost.remove(), 0);
    }

    updateSortTarget(event, card, index) {
        if (this.dragFrom == null) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "move";
        const rect = card.getBoundingClientRect();
        const insertAfter = event.clientX >= rect.left + rect.width / 2;
        this.dragInsert = index + (insertAfter ? 1 : 0);
        this.clearDropMarkers();
        card.style.boxShadow = insertAfter
            ? "inset -4px 0 #ffd75a"
            : "inset 4px 0 #ffd75a";
    }

    clearDropMarkers() {
        this.grid.querySelectorAll("[data-wzq-sort-card]").forEach((card) => {
            card.style.boxShadow = "";
        });
    }

    commitSort(insertPosition) {
        if (this.dragFrom == null) return;
        const names = namesOf(this.node);
        const from = this.dragFrom;
        if (from < 0 || from >= names.length) {
            this.endSort();
            return;
        }
        let target = Math.max(0, Math.min(Number(insertPosition) || 0, names.length));
        const [moved] = names.splice(from, 1);
        if (target > from) target -= 1;
        target = Math.max(0, Math.min(target, names.length));
        names.splice(target, 0, moved);

        this.dragCommitted = true;
        this.suppressCardClick = true;
        this.selected = new Set([target]);
        this.lastSelected = target;
        setNames(this.node, names);
        setWidget(this.node, "index", target);
        this.saveMultiNames(names);
        this.endSort();
        setTimeout(() => { this.suppressCardClick = false; }, 0);
    }

    endSort() {
        const from = this.dragFrom;
        const committed = this.dragCommitted;
        this.dragFrom = null;
        this.dragInsert = null;
        this.dragCommitted = false;
        this.clearDropMarkers();
        if (!committed && from != null) {
            this.selected = new Set([from]);
            this.lastSelected = from;
            setWidget(this.node, "index", from);
        }
        this.render();
    }

    updateControls() {
        const count = namesOf(this.node).length;
        const batch = Boolean(widget(this.node, "batch_mode")?.value);
        this.uploadModeButton.textContent = this.isSingle ? "单图" : "多图";
        this.uploadModeButton.style.color = "#ff7777";
        this.maskGroup.style.display = this.isSingle && count ? "flex" : "none";
        this.outputModeButton.textContent = batch ? "批次" : "列表";
        this.outputModeButton.style.borderColor = batch ? "#69ce6d" : "#6699ff";
        this.outputModeButton.style.opacity = this.isSingle || count <= 1 ? ".4" : "1";
        this.outputModeButton.style.cursor = this.isSingle || count <= 1 ? "default" : "pointer";
        this.maskToggle.textContent = this.maskEditing ? "退出遮罩" : "遮罩:关";
        this.maskToggle.style.borderColor = this.maskEditing ? "#ff7777" : "var(--border-color)";
        this.brushButton.style.borderColor = this.maskTool === "brush" ? "#69ce6d" : "var(--border-color)";
        this.eraserButton.style.borderColor = this.maskTool === "eraser" ? "#ff7777" : "var(--border-color)";
        this.maskCanvas.style.display = this.isSingle && count ? "block" : "none";
        this.maskCanvas.style.pointerEvents = this.maskEditing ? "auto" : "none";
    }

    layoutSingle(resetCanvas) {
        if (!this.isSingle || !this.singleImage.naturalWidth) return;
        const width = this.stage.clientWidth;
        const height = this.stage.clientHeight;
        const scale = Math.min(width / this.singleImage.naturalWidth, height / this.singleImage.naturalHeight);
        const drawWidth = Math.max(1, Math.round(this.singleImage.naturalWidth * scale));
        const drawHeight = Math.max(1, Math.round(this.singleImage.naturalHeight * scale));
        const left = Math.round((width - drawWidth) / 2);
        const top = Math.round((height - drawHeight) / 2);
        for (const element of [this.singleImage, this.maskCanvas]) {
            element.style.left = `${left}px`;
            element.style.top = `${top}px`;
            element.style.width = `${drawWidth}px`;
            element.style.height = `${drawHeight}px`;
        }
        const maskScale = Math.min(1, MASK_MAX_EDGE / Math.max(this.singleImage.naturalWidth, this.singleImage.naturalHeight));
        const maskWidth = Math.max(1, Math.round(this.singleImage.naturalWidth * maskScale));
        const maskHeight = Math.max(1, Math.round(this.singleImage.naturalHeight * maskScale));
        if (resetCanvas || this.maskCanvas.width !== maskWidth || this.maskCanvas.height !== maskHeight) {
            this.maskCanvas.width = maskWidth;
            this.maskCanvas.height = maskHeight;
            const data = String(widget(this.node, "mask_data")?.value || "");
            if (data) {
                const mask = new Image();
                mask.onload = () => this.maskCanvas.getContext("2d").drawImage(mask, 0, 0, this.maskCanvas.width, this.maskCanvas.height);
                mask.src = data;
            }
        }
    }

    bindMaskDrawing() {
        const point = (event) => {
            const rect = this.maskCanvas.getBoundingClientRect();
            return {
                x: (event.clientX - rect.left) * this.maskCanvas.width / rect.width,
                y: (event.clientY - rect.top) * this.maskCanvas.height / rect.height,
            };
        };
        const draw = (event) => {
            if (!this.drawing) return;
            const next = point(event);
            const ctx = this.maskCanvas.getContext("2d");
            ctx.save();
            ctx.lineWidth = this.brushSize;
            ctx.lineCap = "round";
            ctx.lineJoin = "round";
            ctx.strokeStyle = "white";
            ctx.globalCompositeOperation = this.maskTool === "eraser" || event.buttons === 2 ? "destination-out" : "source-over";
            ctx.beginPath();
            ctx.moveTo(this.lastMaskPoint.x, this.lastMaskPoint.y);
            ctx.lineTo(next.x, next.y);
            ctx.stroke();
            ctx.restore();
            this.lastMaskPoint = next;
        };
        this.maskCanvas.oncontextmenu = (event) => event.preventDefault();
        this.maskCanvas.onpointerdown = (event) => {
            if (!this.maskEditing) return;
            event.preventDefault();
            this.drawing = true;
            this.lastMaskPoint = point(event);
            this.maskCanvas.setPointerCapture(event.pointerId);
            draw(event);
        };
        this.maskCanvas.onpointermove = draw;
        const finish = () => {
            if (!this.drawing) return;
            this.drawing = false;
            setWidget(this.node, "mask_data", this.maskCanvas.toDataURL("image/png"));
        };
        this.maskCanvas.onpointerup = finish;
        this.maskCanvas.onpointercancel = finish;
    }

    clearMask() {
        const ctx = this.maskCanvas.getContext("2d");
        ctx.clearRect(0, 0, this.maskCanvas.width, this.maskCanvas.height);
        setWidget(this.node, "mask_data", "");
    }

    invertMask() {
        if (!this.maskCanvas.width) return;
        const ctx = this.maskCanvas.getContext("2d");
        const image = ctx.getImageData(0, 0, this.maskCanvas.width, this.maskCanvas.height);
        for (let index = 0; index < image.data.length; index += 4) {
            const value = 255 - image.data[index + 3];
            image.data[index] = 255;
            image.data[index + 1] = 255;
            image.data[index + 2] = 255;
            image.data[index + 3] = value;
        }
        ctx.putImageData(image, 0, 0);
        setWidget(this.node, "mask_data", this.maskCanvas.toDataURL("image/png"));
    }

    destroy() {
        this.previewDialog?.remove();
        this.previewDialog = null;
        this.stageResize?.disconnect();
        customFolderButtonGroups.delete(this.customFolderButtons);
        window.removeEventListener("paste", this.pasteHandler, true);
        this.root?.removeEventListener("wheel", this.canvasWheelHandler);
        this.wheelParent?.removeEventListener("wheel", this.canvasWheelHandler);
    }
}

function hideWidget(item) {
    if (!item) return;
    item.type = "hidden";
    item.hidden = true;
    item.computeSize = () => [0, 0];
}

function ensureWidget(node, name, defaultValue) {
    let item = widget(node, name);
    if (!item) item = node.addWidget("text", name, defaultValue, null, { serialize: true });
    if (item.value == null) item.value = defaultValue;
    hideWidget(item);
    return item;
}

function ensureOutputSlots(node) {
    const outputs = Array.isArray(node.outputs) ? node.outputs : [];
    const primary = outputs[0] || { links: null };
    const oldMaskIndex = outputs.findIndex((output) => output?.type === "MASK");
    const mask = oldMaskIndex >= 0 ? outputs[oldMaskIndex] : { links: null };
    const single = outputs.find((output, index) => index > 0 && output?.type === "IMAGE") || { links: null };

    Object.assign(primary, { type: "IMAGE", name: "图像", label: "图像", slot_index: 0 });
    Object.assign(single, { type: "IMAGE", name: "单图", label: "单图", slot_index: 1 });
    Object.assign(mask, { type: "MASK", name: "遮罩", label: "遮罩", slot_index: 2 });
    node.outputs = [primary, single, mask];

    if (oldMaskIndex >= 0 && oldMaskIndex !== 2 && Array.isArray(mask.links)) {
        for (const linkId of mask.links) {
            const link = app.graph?.links?.[linkId] ?? app.graph?.links?.get?.(linkId);
            if (link && String(link.origin_id) === String(node.id)) link.origin_slot = 2;
        }
    }
}

app.registerExtension({
    name: "wzq.image_loader",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name === SPLIT_NODE_NAME) {
            registerSplitOutputs(nodeType);
            return;
        }
        if (nodeData.name !== NODE_NAME) return;
        nodeData.output = ["IMAGE", "IMAGE", "MASK"];
        nodeData.output_name = ["图像", "单图", "遮罩"];
        nodeData.output_is_list = [true, false, false];
        nodeData.outputs = [
            { type: "IMAGE", name: "图像", label: "图像" },
            { type: "IMAGE", name: "单图", label: "单图" },
            { type: "MASK", name: "遮罩", label: "遮罩" },
        ];
        const originalCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            const result = originalCreated?.apply(this, arguments);
            ensureOutputSlots(this);
            for (const name of ["image_list", "index", "batch_mode"]) hideWidget(widget(this, name));
            ensureWidget(this, "mask_data", "");
            ensureWidget(this, "upload_mode", "append");
            ensureWidget(this, "crop_data", "");
            this.setSize([Math.max(560, this.size?.[0] || 0), Math.max(520, this.size?.[1] || 0)]);
            this.minWidth = Math.max(420, this.minWidth || 0);
            this.minHeight = Math.max(360, this.minHeight || 0);
            this._wzqImageGallery = new ImageLoaderGallery(this);
            return result;
        };

        const originalConfigure = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function () {
            const result = originalConfigure?.apply(this, arguments);
            ensureOutputSlots(this);
            setTimeout(() => {
                ensureOutputSlots(this);
                this._wzqImageGallery?.render();
                refreshLoaderSplits(this);
            }, 0);
            return result;
        };

        const originalRemoved = nodeType.prototype.onRemoved;
        nodeType.prototype.onRemoved = function () {
            this._wzqImageGallery?.destroy();
            return originalRemoved?.apply(this, arguments);
        };
    },
});

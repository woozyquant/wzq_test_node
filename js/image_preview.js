import { api } from "../../scripts/api.js";
import { createRegionEditor } from "./image_region.js";

export function previewUrl(name, fullSize = false) {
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

export function button(label, title = label) {
    const element = document.createElement("button");
    element.type = "button";
    element.textContent = label;
    element.title = title;
    element.style.cssText = "width:100%;padding:6px 3px;border:1px solid var(--border-color);border-radius:5px;background:var(--comfy-input-bg);color:var(--input-text);font-size:12px;line-height:1.25;cursor:pointer;white-space:nowrap;";
    element.onmouseenter = () => { element.style.filter = "brightness(1.2)"; };
    element.onmouseleave = () => { element.style.filter = ""; };
    return element;
}

export function showImagePreview(name, filename, region, onSave) {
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
            const rect = region;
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
        if (editor) onSave(editor.region);
    }, { once: true });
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
    return dialog;
}

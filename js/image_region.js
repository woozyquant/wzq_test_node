const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

// Source pixels. A side handle keeps the opposite side's midpoint fixed.
export function resizeRegion([x, y, w, h], handle, px, py, ratio, width, height) {
    const dx = handle.includes("w") ? -1 : handle.includes("e") ? 1 : 0;
    const dy = handle.includes("n") ? -1 : handle.includes("s") ? 1 : 0;
    const ax = x + (1 - dx) * w / 2;
    const ay = y + (1 - dy) * h / 2;
    const limit = (a, d, size) => d > 0 ? size - a : d < 0 ? a : 2 * Math.min(a, size - a);
    const maxW = limit(ax, dx, width);
    const maxH = limit(ay, dy, height);
    if (dx) w = Math.max(1, (px - ax) * dx);
    if (dy) h = Math.max(1, (py - ay) * dy);
    if (ratio) {
        w = Math.min(Math.max(dx ? w : 0, dy ? h * ratio : 0), maxW, maxH * ratio);
        h = w / ratio;
    }
    w = clamp(Math.round(w), 1, maxW);
    h = clamp(Math.round(h), 1, maxH);
    return [Math.round(ax - (1 - dx) * w / 2), Math.round(ay - (1 - dy) * h / 2), w, h];
}

export function createRegionEditor(image, initial) {
    const width = image.naturalWidth, height = image.naturalHeight;
    const root = document.createElement("div");
    root.style.cssText = "display:grid;grid-template-columns:76px 1fr;grid-template-rows:1fr auto;min-height:0;background:#232832;user-select:none;";
    const add = (parent, css, tag = "div") => {
        const el = document.createElement(tag);
        el.style.cssText = css;
        parent.append(el);
        return el;
    };
    const menu = add(root, "grid-row:span 2;overflow:auto;padding:6px;");
    const stage = add(root, "container-type:size;display:grid;place-items:center;margin:16px;min-height:0;");
    const area = add(stage, `position:relative;width:min(100cqw,${100 * width / height}cqh);aspect-ratio:${width}/${height};touch-action:none;cursor:crosshair;`);
    const photo = add(area, "position:absolute;width:100%;height:100%;pointer-events:none;", "img");
    photo.src = image.src;
    const readout = add(root, "text-align:center;padding:0 0 12px;color:#ccc;font-variant-numeric:tabular-nums;");
    const shade = add(area, "position:absolute;inset:0;overflow:hidden;pointer-events:none;");
    const hole = add(shade, "position:absolute;box-shadow:0 0 0 100vmax #0009;");
    const frame = add(area, "position:absolute;outline:2px solid white;cursor:move;");
    for (const p of [1, 2]) {
        add(frame, `position:absolute;inset:0 auto 0 ${p * 100 / 3}%;border-left:1px solid #fff8;`);
        add(frame, `position:absolute;inset:${p * 100 / 3}% 0 auto;border-top:1px solid #fff8;`);
    }
    add(frame, "position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);color:white;font:30px/1 sans-serif;pointer-events:none;").textContent = "⌖";
    for (const dir of ["nw","ne","se","sw","n","s","e","w"]) {
        const left = dir.includes("w") ? 0 : dir.includes("e") ? 100 : 50;
        const top = dir.includes("n") ? 0 : dir.includes("s") ? 100 : 50;
        const grip = add(frame, `position:absolute;left:${left}%;top:${top}%;transform:translate(-50%,-50%);width:${left === 50 ? "min(25%,44px)" : "10px"};height:${top === 50 ? "min(25%,44px)" : "10px"};background:white;border-radius:4px;cursor:${dir}-resize;`);
        grip.dataset.dir = dir;
    }

    let region = initial, ratio = 0, drag;
    function draw() {
        frame.hidden = shade.hidden = !region;
        const [x,y,w,h] = region || [0,0,width,height];
        readout.textContent = `${w} × ${h} px`;
        for (const el of [frame, hole]) {
            Object.assign(el.style, {left: x/width*100+"%", top: y/height*100+"%", width: w/width*100+"%", height: h/height*100+"%"});
        }
    }
    function fit() {
        const [x,y,w,h] = region || [0,0,width,height];
        const r = ratio || width / height;
        const size = Math.min(w, h*r) * (region ? 1 : 0.8);
        const rw = Math.max(1, Math.round(size)), rh = Math.max(1, Math.round(size/r));
        region = [Math.round(x+(w-rw)/2), Math.round(y+(h-rh)/2), rw, rh];
    }
    for (const label of ["清除","自由","1:1","2:3","3:2","3:4","4:3","9:16","16:9","21:9","1:2","2:1"]) {
        const btn = add(menu, "display:block;width:100%;padding:0;height:clamp(30px,6vh,52px);border:0;background:transparent;color:#bbc0ca;cursor:pointer;font-size:16px;", "button");
        btn.type = "button";
        btn.textContent = label;
        if (label === "清除") btn.style.cssText += "color:#ff7070;border-bottom:1px solid #454951;";
        if (label === "自由") btn.style.color = "#83edbc";
        btn.onclick = () => {
            if (label === "清除") region = null;
            else {
                for (const item of Array.from(menu.children).slice(1)) item.style.color = item === btn ? "#83edbc" : "#bbc0ca";
                const [a,b] = label.split(":").map(Number);
                ratio = a/b || 0;
                if (ratio || !region) fit();
            }
            draw();
        };
    }
    const point = event => {
        const box = area.getBoundingClientRect();
        return [clamp(Math.round((event.clientX-box.left)*width/box.width),0,width),
                clamp(Math.round((event.clientY-box.top)*height/box.height),0,height)];
    };
    area.onpointerdown = event => {
        if (event.button !== 0 || drag) return;
        area.setPointerCapture(event.pointerId);
        const [x,y] = point(event);
        drag = {id:event.pointerId, x, y, start:region, mode:event.target.dataset.dir || (frame.contains(event.target) ? "move" : "new")};
    };
    area.onpointermove = event => {
        if (event.pointerId !== drag?.id) return;
        const [px,py] = point(event);
        const {x,y,start,mode} = drag;
        if (mode === "move") {
            const [l,t,w,h] = start;
            region = [clamp(l+px-x,0,width-w),clamp(t+py-y,0,height-h),w,h];
        } else if (mode === "new") {
            if (px === x || py === y) return;
            region = resizeRegion([x,y,0,0], (py<y?"n":"s")+(px<x?"w":"e"), px,py,ratio,width,height);
        } else {
            region = resizeRegion(start,mode,px,py,ratio,width,height);
        }
        draw();
    };
    area.onlostpointercapture = () => { drag = null; };
    if (!region) fit();
    draw();
    return { root, get region() { return region; } };
}

import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

function createRenderer(canvas) {
    const gl = canvas.getContext("webgl2", { alpha: false, antialias: false });
    if (!gl) throw new Error("请启用浏览器硬件加速或使用支持 WebGL 2 的浏览器");

    const program = gl.createProgram();
    function attach(type, source) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
        gl.attachShader(program, shader);
        gl.deleteShader(shader);
    }
    attach(gl.VERTEX_SHADER, `#version 300 es
        out vec2 screen;
        void main() {
            screen = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
            gl_Position = vec4(screen, 0.0, 1.0);
        }`);
    attach(gl.FRAGMENT_SHADER, `#version 300 es
        precision highp float;
        in vec2 screen;
        uniform sampler2D panorama;
        uniform vec4 view;
        out vec4 color;
        const float PI = 3.141592653589793;
        void main() {
            vec2 p = screen * view.zw;
            float c = cos(view.y), s = sin(view.y);
            vec3 ray = vec3(p.x, p.y * c + s, c - p.y * s);
            float longitude = atan(ray.x, ray.z) + view.x;
            float latitude = atan(ray.y, length(ray.xz));
            color = texture(panorama, vec2(0.5 + longitude / (2.0 * PI), 0.5 - latitude / PI));
        }`);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    const view = gl.getUniformLocation(program, "view");
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    return {
        load(image) {
            const max = gl.getParameter(gl.MAX_TEXTURE_SIZE);
            if (Math.max(image.width, image.height) > max) throw new Error("图片超出显卡纹理上限 " + max + " px");
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
        },
        draw(yaw, pitch, fov) {
            const scale = Math.tan(fov * Math.PI / 360);
            gl.viewport(0, 0, canvas.width, canvas.height);
            gl.uniform4f(view, yaw, pitch, scale, scale * canvas.height / canvas.width);
            gl.drawArrays(gl.TRIANGLES, 0, 3);
        },
        destroy() {
            gl.deleteTexture(texture);
            gl.deleteProgram(program);
        },
    };
}

function createViewer(node) {
    const root = document.createElement("div");
    root.style.cssText = "position:relative;display:flex;flex-direction:column;background:#111820;color:#e9eff5;overflow:hidden;border-radius:8px;font:14px sans-serif";
    root.innerHTML = `
        <canvas style="width:100%;flex:1;min-height:0;cursor:grab;touch-action:none"></canvas>
        <div style="position:absolute;top:45%;width:100%;text-align:center;pointer-events:none">运行工作流或打开 2:1 全景图</div>
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:8px">
            <input type="file" accept="image/png,image/jpeg,image/webp" hidden>
            <button>打开图片</button><select hidden></select><button>自动旋转</button>
            <button>复位</button><button>全屏</button><button>保存视角</button>
            <span style="margin-left:auto">拖动环视 · 滚轮缩放</span>
        </div>`;
    const canvas = root.querySelector("canvas");
    const message = canvas.nextElementSibling;
    const [open, rotate, reset, fullscreen, save] = root.querySelectorAll("button");
    const picker = root.querySelector("input");
    const batch = root.querySelector("select");
    const label = root.querySelector("span");
    for (const button of root.querySelectorAll("button")) {
        button.type = "button";
        button.style.cssText = "background:#314253;color:white;border:none;border-radius:5px;padding:7px 10px;cursor:pointer";
    }
    node.addDOMWidget("panorama", "div", root, { serialize: false, getMinHeight: () => 250 });

    let renderer, current, frame, lastTime;
    let yaw = 0, pitch = 0, fov = 85;
    function draw() {
        if (renderer && !message.textContent) renderer.draw(yaw, pitch, fov);
    }
    const resize = new ResizeObserver(() => {
        if (!canvas.clientWidth || !canvas.clientHeight) return;
        canvas.width = Math.round(canvas.clientWidth * devicePixelRatio);
        canvas.height = Math.round(canvas.clientHeight * devicePixelRatio);
        draw();
    });
    resize.observe(canvas);

    function stop() {
        cancelAnimationFrame(frame);
        frame = null;
        rotate.textContent = "自动旋转";
    }
    function animate(now) {
        yaw = (yaw + Math.min(now - lastTime, 100) * 0.0002) % (2 * Math.PI);
        lastTime = now;
        draw();
        frame = requestAnimationFrame(animate);
    }
    rotate.onclick = () => {
        if (frame != null) return stop();
        if (message.textContent) return;
        rotate.textContent = "暂停";
        lastTime = performance.now();
        frame = requestAnimationFrame(animate);
    };
    reset.onclick = () => {
        stop();
        yaw = pitch = 0;
        fov = 85;
        draw();
    };
    async function load(source) {
        stop();
        message.textContent = "正在加载…";
        const image = current = new Image();
        image.src = source;
        try {
            await image.decode();
            if (current !== image) return;
            renderer ??= createRenderer(canvas);
            renderer.load(image);
            message.textContent = "";
            label.textContent = image.width + " × " + image.height;
            reset.onclick();
        } catch (error) {
            if (current === image) message.textContent = error.message;
        } finally {
            if (current === image) current = null;
        }
    }
    open.onclick = () => picker.click();
    picker.onchange = async () => {
        if (!picker.files.length) return;
        const url = URL.createObjectURL(picker.files[0]);
        picker.value = "";
        batch.hidden = true;
        await load(url);
        URL.revokeObjectURL(url);
    };
    batch.onchange = () => load(batch.value);

    for (const event of ["pointerdown", "pointermove", "pointerup", "dblclick", "wheel"]) {
        root.addEventListener(event, e => e.stopPropagation());
    }
    let x, y;
    canvas.onpointerdown = e => {
        if (e.button !== 0) return;
        stop();
        canvas.setPointerCapture(e.pointerId);
        canvas.style.cursor = "grabbing";
        x = e.clientX;
        y = e.clientY;
    };
    canvas.onlostpointercapture = () => canvas.style.cursor = "grab";
    canvas.onpointermove = e => {
        if (!canvas.hasPointerCapture(e.pointerId)) return;
        const rate = fov * Math.PI / 180 / canvas.getBoundingClientRect().width;
        yaw -= (e.clientX - x) * rate;
        pitch = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, pitch + (e.clientY - y) * rate));
        x = e.clientX;
        y = e.clientY;
        draw();
    };
    canvas.onwheel = e => {
        e.preventDefault();
        fov = Math.max(25, Math.min(120, fov + Math.sign(e.deltaY) * 5));
        draw();
    };
    canvas.ondblclick = fullscreen.onclick = () => {
        if (document.fullscreenElement === root) document.exitFullscreen();
        else root.requestFullscreen();
    };
    save.onclick = () => {
        if (message.textContent) return;
        draw();
        canvas.toBlob(blob => {
            const link = document.createElement("a");
            link.href = URL.createObjectURL(blob);
            link.download = "perspective-" + Date.now() + ".png";
            link.click();
            setTimeout(() => URL.revokeObjectURL(link.href), 10000);
        });
    };
    return {
        show(files) {
            batch.replaceChildren(...files.map((file, i) => new Option(
                (i + 1) + " / " + files.length, api.apiURL("/view?" + new URLSearchParams(file))
            )));
            batch.hidden = files.length < 2;
            load(batch.value);
        },
        destroy() {
            stop();
            current = null;
            resize.disconnect();
            renderer?.destroy();
        },
    };
}

app.registerExtension({
    name: "WZQ.PanoramaPreview",
    beforeRegisterNodeDef(nodeType, data) {
        if (data.name !== "WZQPanoramaPreview") return;
        const proto = nodeType.prototype;
        const { onNodeCreated, onExecuted, onRemoved } = proto;
        proto.onNodeCreated = function () {
            const result = onNodeCreated?.apply(this, arguments);
            this.wzqPanorama = createViewer(this);
            this.setSize([680, 480]);
            return result;
        };
        proto.onExecuted = function (message) {
            const result = onExecuted?.apply(this, arguments);
            if (message?.wzq_panoramas?.length) this.wzqPanorama.show(message.wzq_panoramas);
            return result;
        };
        proto.onRemoved = function () {
            this.wzqPanorama.destroy();
            return onRemoved?.apply(this, arguments);
        };
    },
});

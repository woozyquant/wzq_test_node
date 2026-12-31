import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";

class Element {
    children = [];
    style = {};
    classList = {toggle() {}};
    events = {};
    addEventListener(type, handler) { this.events[type] = handler; }
    setAttribute() {}
    attachShadow() { return this; }
    append(el) { this.children.push(el); }
    replaceChildren() { this.children = []; }
    all(cls) {
        return this.children.flatMap(c => [...(c.className === cls ? [c] : []), ...c.all(cls)]);
    }
}

test("material slots, workflow restore, references and upload", async () => {
    const code = (await readFile(new URL("../js/materials.js", import.meta.url), "utf8"))
        .replace(/^import .*$/gm, "");
    let extension, host, resizeCount = 0, saveRegion;
    const previews = [];
    vm.runInNewContext(code, {
        clearTimeout, setTimeout,
        showImagePreview(file, name, initial, save) {
            assert.equal(file, "2.jpg");
            assert.equal(initial, null);
            saveRegion = save;
            return new Element();
        },
        app:{registerExtension(ext) { extension = ext; }},
        api:{apiURL:s => { previews.push(s); return s; }, fetchApi:async () => ({ok:true, json:async () => ({name:"v.mp4"})})},
        document:{createElement:() => new Element()},
        requestAnimationFrame:fn => fn(), URLSearchParams, FormData,
    });
    const prompt = {name:"prompt", value:"test"};
    class MaterialNode {}
    extension.beforeRegisterNodeDef(MaterialNode, {name:"WZQMaterials"});
    const widget = {name:"files", type:"text", value:"{}"};
    const node = Object.assign(new MaterialNode(), {
        comfyClass:"WZQMaterials", widgets:[widget],
        inputs:[{name:"files", type:"WZQ_MATERIAL_FILES"}],
        removeInput(i) { this.inputs.splice(i, 1); },
        graph:{links:{7:{target_id:1}}, getNodeById:() => ({type:"WFMAGI2TextEncode",widgets:[prompt]})},
        outputs:[{links:[7]}], size:[350,250], setSize(s) { resizeCount++; this.size = s; }, setDirtyCanvas() {},
        addDOMWidget(name, type, element, options) {
            assert.equal(host, undefined);
            assert.equal(options.serialize, false);
            host = element;
        }
    });
    node.onNodeCreated();
    extension.nodeCreated(node);
    assert.equal(widget.hidden, true);
    assert.equal(node.inputs.length, 0);
    assert.equal(host.all("pick empty").length, 7);
    assert.ok(host.all("pick empty").every(b => b.textContent === "+" && b.onclick));
    assert.equal(host.all("cell").length, 7);
    widget.value = JSON.stringify({images:["1.jpg","2.jpg","3.jpg"],audio:["a.wav"]});
    node.onConfigure();
    assert.equal(host.all("grid images")[0].children.length, 4);
    host.all("badge")[3].onclick();
    assert.equal(prompt.value, "test ref_4 ");
    const pick = host.all("pick")[1];
    pick.onclick({detail:1});
    pick.onclick({detail:2});
    pick.ondblclick({preventDefault(){}, stopPropagation(){}});
    saveRegion([4, 5, 20, 30]);
    assert.match(previews.at(-1), /2.jpg&crop=4,5,20,30$/);
    host.all("remove")[0].onclick();
    assert.deepEqual(JSON.parse(widget.value).crops, [[4, 5, 20, 30], null]);
    host.all("remove")[0].onclick();
    assert.equal(JSON.parse(widget.value).crops, undefined);
    assert.equal(host.all("badge")[0].textContent, "首帧");
    host.all("grid video")[0].children[0].events.drop({
        preventDefault(){}, stopPropagation(){},
        dataTransfer:{types:["Files"],files:[new File(["test"],"v.mp4")]},
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(JSON.parse(widget.value).video, ["v.mp4"]);
    assert.equal(host.all("badge")[2].textContent, "ref_2");
    const cells = host.all("cell");
    const before = resizeCount;
    for (let i = 0; i < 50; i++) host.all("sound")[0].onclick();
    assert.ok(host.all("cell").every((cell, i) => cell === cells[i]));
    assert.equal(resizeCount, before);
    assert.equal(previews.length, 4);
    assert.ok(previews.every(url => url.startsWith("/wzq/image-loader/thumb?name=")));
});

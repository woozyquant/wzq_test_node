import assert from "node:assert/strict";
import test from "node:test";
import {collectOutputMedia, migrateMediaOutputs} from "../js/common/h3_media_output.js";

test("migrate saved output links once, including nested graphs", () => {
    const old = () => ({id:5, type:"WZQMiniMaxH3MediaOutput",
        outputs:[{name:"first_frame",links:[3]}, {name:"last_frame",links:[4]}]});
    const nested = {nodes:[old()],links:[{origin_id:5,origin_slot:1}]};
    const graph = {nodes:[old()], links:[[3,5,0,8,1,"IMAGE"],[4,5,1,9,1,"IMAGE"],[6,7,1,9,2,"IMAGE"]],
        definitions:{subgraphs:[nested]}};
    migrateMediaOutputs(graph);
    migrateMediaOutputs(graph);
    assert.deepEqual(graph.links.map(link => link[2]), [1,2,1]);
    assert.equal(nested.links[0].origin_slot, 2);
    assert.equal(graph.nodes[0].outputs[0].name, "media_out");
    assert.deepEqual(graph.nodes[0].outputs[1].links, [3]);
});

test("Prompt previews reflect direct media, crops and upstream slots", () => {
    const data = {images:["a.png"], crops:[[1,2,3,4]], video:["v.mp4"], audio:["a.wav","b.wav"]};
    const origin = {id:7, type:"WZQMaterials", widgets:[{name:"files",value:JSON.stringify(data)}]};
    const items = new Map([["first_frame",{name:"earlier.png"}]]);
    collectOutputMedia({}, items, () => origin);
    assert.equal(items.get("first_frame").name, "earlier.png");
    assert.deepEqual(items.get("ref_image_1").crop, [1,2,3,4]);
    assert.equal(items.get("ref_video_1").previewName, "v.mp4");
    assert.equal(items.get("ref_audio_2").previewName, "b.wav");
});

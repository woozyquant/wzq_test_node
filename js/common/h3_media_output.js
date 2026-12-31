const OUTPUT = "WZQMiniMaxH3MediaOutput";

// Saved LiteGraph workflows address outputs by index. Migrate only the old layout.
export function migrateMediaOutputs(graph) {
    const shifted = new Set();
    for (const node of graph.nodes || []) {
        if (node.type !== OUTPUT || node.outputs?.[0]?.name !== "first_frame") continue;
        shifted.add(String(node.id));
        node.outputs.unshift({name:"media_out", type:"WZQ_H3_MEDIA", links:null});
        node.outputs.forEach((output, index) => { output.slot_index = index; });
    }
    if (shifted.size) {
        for (const link of graph.links || []) {
            if (Array.isArray(link)) {
                if (shifted.has(String(link[1]))) link[2] = Number(link[2]) + 1;
            } else if (shifted.has(String(link.origin_id))) {
                link.origin_slot = Number(link.origin_slot) + 1;
            }
        }
    }
    for (const subgraph of graph.definitions?.subgraphs || []) migrateMediaOutputs(subgraph);
}

export function collectOutputMedia(node, collected, linkedOrigin, sourceFilename) {
    for (const [port, key, kind, limit] of [
        ["images", "images", "image", 9],
        ["videos", "video", "video", 3],
        ["audios", "audio", "audio", 3],
    ]) {
        const origin = linkedOrigin(node, port);
        if (!origin) continue;
        let names, crops;
        if ((origin.comfyClass || origin.type) === "WZQMaterials") {
            let files;
            try { files = JSON.parse(origin.widgets?.find(w => w.name === "files")?.value || "{}"); }
            catch { continue; }
            names = files?.[key] || [];
            if (typeof names === "string") names = [names];
            if (!Array.isArray(names)) continue;
            if (kind === "image") crops = files?.crops;
        } else {
            names = [sourceFilename(origin, kind)];
        }
        names.slice(0, limit).forEach((previewName, i) => {
            const entry = {
                kind, previewName, name:previewName || origin.title || origin.type,
                muted:false, external:true, sourceNodeId:origin.id,
            };
            const crop = crops?.[i];
            if (Array.isArray(crop) && crop.length === 4 && crop.every(Number.isSafeInteger)) {
                entry.crop = crop;
            }
            collected.set("ref_" + kind + "_" + (i + 1), entry);
            if (kind === "image" && names.length === 1 && !collected.has("first_frame")) {
                collected.set("first_frame", {...entry});
            }
        });
    }
}

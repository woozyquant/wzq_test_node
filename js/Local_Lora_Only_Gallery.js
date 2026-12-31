import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { RgthreeLoraInfoDialog } from "/extensions/wzq_test_node/lorainfo/lorainfo.js";

function escapeMediaUrl(value) {
    return String(value ?? "")
        .replaceAll("&", "&amp;")
        .replaceAll('"', "&quot;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;");
}

function getCachedMediaUrl(url) {
    const source = String(url || "");
    const route = /^https?:\/\//i.test(source)
        ? `/wzq/api/lora_media?url=${encodeURIComponent(source)}`
        : source;
    return escapeMediaUrl(route);
}

function enforceMutedVideo(video) {
    if (!video) return;
    const enforceMuted = () => {
        video.defaultMuted = true;
        video.muted = true;
        video.volume = 0;
    };
    enforceMuted();
    if (video.dataset.wzqMuteGuard !== "1") {
        video.dataset.wzqMuteGuard = "1";
        video.addEventListener("volumechange", enforceMuted);
        video.addEventListener("play", enforceMuted);
    }
    video.playsInline = true;
}

const LocalLoraOnlyGalleryNode = {
    name: "LocalLoraOnlyGallery",
    isLoading: false,
    currentPage: 1,
    totalPages: 1,
    
    async getLoras(filter_tag = "", mode = "OR", folder = "", page = 1, selected_loras = [], name_filter = "", sort_order = "name") {
        this.isLoading = true;
        try {
            let url = `/wzq/localloragallery/get_loras?filter_tag=${encodeURIComponent(filter_tag)}&mode=${mode}&folder=${encodeURIComponent(folder)}&page=${page}&name_filter=${encodeURIComponent(name_filter)}&sort_order=${encodeURIComponent(sort_order)}`;
            selected_loras.forEach(lora => {
                url += `&selected_loras=${encodeURIComponent(lora)}`;
            });
            const response = await api.fetchApi(url);
            const data = await response.json();
            this.totalPages = data.total_pages || 1;
            this.currentPage = data.current_page || 1;
            return data;
        } catch (error) {
            console.error("LocalLoraGallery: Error fetching LoRAs:", error);
            return { loras: [], folders: [], total_pages: 1, current_page: 1 };
        } finally {
            this.isLoading = false;
        }
    },

    async updateMetadata(lora_name, data) {
        try {
            const body = { lora_name, ...data };
            const response = await api.fetchApi("/wzq/localloragallery/update_metadata", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body),
            });
            return response.ok;
        } catch(e) {
            console.error("LocalLoraGallery: Failed to update metadata", e);
            return false;
        }
    },

    async setUiState(nodeId, galleryId, state) {
        try {
            await api.fetchApi("/wzq/localloragallery/set_ui_state", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ 
                    node_id: nodeId, 
                    gallery_id: galleryId,
                    state: state 
                }),
            });
        } catch(e) {
            console.error("LocalLoraGallery: Failed to set UI state", e);
        }
    },

    setup(nodeType, nodeData) {
        const onConfigure = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function () {
            onConfigure?.apply(this, arguments);
            this.isDeserialized = true;
            if (this.outputs.length === 1 && nodeData.output_name?.[1] === "prompt") {
                this.addOutput("prompt", "STRING");
            }
        };

        const onNodeCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            const result = onNodeCreated?.apply(this, arguments);

            if (!this.properties || !this.properties.lora_gallery_unique_id) {
                if (!this.properties) { this.properties = {}; }
                this.properties.lora_gallery_unique_id = "lora-gallery-" + Math.random().toString(36).substring(2, 11);
            }

            const galleryIdWidget = this.addWidget(
                "hidden_text",
                "lora_gallery_unique_id_widget",
                this.properties.lora_gallery_unique_id,
                () => {},
                {}
            );

            galleryIdWidget.serializeValue = () => {
                return this.properties.lora_gallery_unique_id;
            };

            galleryIdWidget.draw = function(ctx, node, widget_width, y, widget_height) {};
            galleryIdWidget.computeSize = function(width) {
                return [0, 0];
            }
            
            const HEADER_HEIGHT = 110;
            const MIN_NODE_WIDTH = 600;

            this.size = [700, 600];
            this.loraData = [];
            this.availableLoras = [];
            this.isModelOnly = nodeData.name.includes("ModelOnly");
            this.selectedCardsForEditing = new Set(); 

            const node_instance = this;
            const selectionWidget = this.addWidget(
                "hidden_text",
                "selection_data",
                this.properties.selection_data || "[]",
                () => {},
                { multiline: true }
            );
            selectionWidget.serializeValue = () => {
                return node_instance.properties["selection_data"] || "[]";
            };
            selectionWidget.draw = function(ctx, node, widget_width, y, widget_height) {};
            selectionWidget.computeSize = function(width) { return [0, 0]; };

            const widgetContainer = document.createElement("div");
            widgetContainer.className = "locallora-container-wrapper";

            widgetContainer.dataset.captureWheel = "true";
            widgetContainer.addEventListener("wheel", (e) => e.stopPropagation());

            this.addDOMWidget("gallery", "div", widgetContainer, {});

            const uniqueId = `locallora-gallery-${this.id}`;
            
            widgetContainer.innerHTML = `
                <style>
                    /* --- General Styles --- */
                    #${uniqueId} .locallora-container {
                        --accent: #83d6bf; --edge: #47494d; --surface: #252629;
                        display: flex; flex-direction: column; height: 100%; overflow: hidden;
                        font: 12px/1.45 "Segoe UI", "Microsoft YaHei UI", sans-serif; color: #e2e4e7;
                    }
                    #${uniqueId} :where(button, input[type=text], select, textarea, .locallora-multiselect-tag-display) {
                        box-sizing: border-box; min-width: 0; height: 30px; padding: 0 9px; border-radius: 6px;
                        border: 1px solid var(--edge); background: var(--surface); color: inherit; font: inherit;
                    }
                    #${uniqueId} :is(button, select) { cursor: pointer; white-space: nowrap; }
                    #${uniqueId} button:hover:not(:disabled), #${uniqueId} select:hover { background: #3a3d40; border-color: #686c70; }
                    #${uniqueId} button:disabled { opacity: .48; cursor: default; }
                    #${uniqueId} :is(button, input, select, textarea):focus-visible { outline: 1px solid var(--accent); outline-offset: -1px; }
                    #${uniqueId} .locallora-selected-list { flex: none; margin: 0 5px; padding: 7px 10px; background: #202124; border: 1px solid var(--edge); border-radius: 9px; }
                    #${uniqueId} .locallora-controls { display: flex; flex-direction: column; padding: 9px 5px; gap: 7px; flex: none; }
                    #${uniqueId} .locallora-controls-row { display: flex; gap: 6px; align-items: center; }
                    #${uniqueId} .prompt-lora { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #abb0b8; }
                    #${uniqueId} .prompt-input { display: block; width: 100%; resize: vertical; user-select: text; height: 46px; min-height: 36px; max-height: 145px; padding: 6px 8px; margin-top: 5px; border-color: #383b40; background: #191b1e; font-size: 13px; outline: none; }
                    #${uniqueId} .locallora-selected-list:focus-within { border-color: var(--accent); }
                    #${uniqueId} .save-prompt { color: var(--accent); background: #243c36; border-color: #38574f; height: 26px; }
                    #${uniqueId} .toggle-gallery-btn { height: 26px; background: transparent; color: #c2c6cb; }
                    #${uniqueId} .search-input { flex: 1.5 1 0; }
                    #${uniqueId} .folder-filter-select { flex: 1 1 0; }
                    #${uniqueId} .sort-order-select { width: 102px; }
                    #${uniqueId} .more-btn[aria-expanded=true] { color: var(--accent); border-color: #598377; }
                    #${uniqueId} .more-row[hidden] { display: none; }
                    #${uniqueId} .locallora-gallery { flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; padding: 1px 5px 5px; display: grid; grid-template-columns: repeat(auto-fill, minmax(136px, 1fr)); gap: 8px; align-content: start; }
                    #${uniqueId} .locallora-lora-card { min-width: 0; cursor: pointer; border: 1px solid #414246; border-radius: 8px; background: #222326; display: flex; flex-direction: column; position: relative; }
                    #${uniqueId} .locallora-lora-card:hover { border-color: #777c81; }
                    #${uniqueId} .locallora-lora-card.selected-flow { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
                    #${uniqueId} .selected-flow:not(:hover)::after { content: '✓'; position: absolute; top: 7px; right: 7px; width: 18px; line-height: 18px; text-align: center; color: #172622; background: var(--accent); border-radius: 50%; font-weight: bold; }
                    #${uniqueId} .locallora-lora-card.selected-edit { border-color: #e7b369; }
                    #${uniqueId} .locallora-media-container { height: 142px; background: #191a1c; border-radius: 7px 7px 0 0; overflow: hidden; display: grid; place-items: center; }
                    #${uniqueId} .locallora-media-container:empty { height: 58px; color: #858a92; background: linear-gradient(135deg,#292b30,#1c1e21); }
                    #${uniqueId} .locallora-media-container:empty::after { content: '暂无预览'; font-size: 11px; }
                    #${uniqueId} .locallora-media-container :is(img,video) { width: 100%; height: 142px; object-fit: cover; }
                    #${uniqueId} .locallora-lora-card-info { padding: 7px 8px; flex-grow: 1; display: flex; flex-direction: column; gap: 4px; }
                    #${uniqueId} .locallora-lora-card p { margin: 0; overflow-wrap: anywhere; font-weight: 500; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
                    #${uniqueId} .lora-card-triggers { font-size: 11px; color: #a5a9af; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
                    #${uniqueId} :is(.lora-card-triggers,.lora-card-tags):empty { display: none; }
                    #${uniqueId} .lora-card-tags { display: flex; flex-wrap: wrap; gap: 3px; min-width: 0; }
                    #${uniqueId} .locallora-lora-card-info .lora-card-tags { max-height: 39px; overflow-y: auto; scrollbar-width: thin; }
                    #${uniqueId} .lora-card-tags .tag { background: #313e40; color: #aad3ce; padding: 1px 5px; font-size: 11px; border-radius: 4px; cursor: pointer; overflow-wrap: anywhere; }
                    #${uniqueId} .lora-card-tags .tag:hover { background: #446264; }

                    /* --- Card Buttons (Edit, Link, Sync) --- */
                    #${uniqueId} .card-btn {
                        position: absolute; width: 22px; height: 22px; background-color: rgba(0,0,0,0.5);
                        color: white; border-radius: 50%; display: flex; align-items: center; justify-content: center;
                        font-size: 14px; cursor: pointer; transition: all 0.2s; opacity: 0; text-decoration: none;
                        z-index: 10;
                    }
                    #${uniqueId} .locallora-lora-card:hover .card-btn { opacity: 1; }
                    #${uniqueId} .card-btn:hover { background-color: rgba(0,0,0,0.8); }

                    #${uniqueId} .lora-card-link-btn { top: 4px; right: 4px; }
                    #${uniqueId} .edit-tags-btn { bottom: 4px; right: 4px; font-size: 12px; }
                    #${uniqueId} .sync-civitai-btn { top: 4px; left: 4px; font-size: 12px; }
                    #${uniqueId} .sync-civitai-btn.loading { animation: spin 1s linear infinite; pointer-events: none; background-color: #4a90e2; }
                    @keyframes spin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }

                    /* --- Scrollbar --- */
                    #${uniqueId} .locallora-gallery::-webkit-scrollbar { width: 8px; }
                    #${uniqueId} .locallora-gallery::-webkit-scrollbar-track { background: #2a2a2a; border-radius: 4px; }
                    #${uniqueId} .locallora-gallery::-webkit-scrollbar-thumb { background-color: #555; border-radius: 4px; }
                    #${uniqueId} .locallora-gallery::-webkit-scrollbar-thumb:hover { background-color: #777; }
                    
                    /* --- Metadata Editor --- */
                    #${uniqueId} .locallora-metadata-editor { display: none; flex-direction: column; gap: 5px; }
                    #${uniqueId} .locallora-metadata-editor.visible { display: flex; }
                    #${uniqueId} .tag-editor-list .tag .remove-tag { margin-left: 4px; color: #fdd; cursor: pointer; font-weight: bold; }
                    
                    #${uniqueId} .tag-filter-input-wrapper { display: flex; flex: 1; min-width: 0; position: relative; }
                    #${uniqueId} .tag-filter-input-wrapper input { width: 100%; padding-right: 25px; }
                    #${uniqueId} .clear-tag-filter-btn { background: none; border: none; position: absolute; right: 0; display: none; }
                    #${uniqueId} .tag-filter-input-wrapper input:not(:placeholder-shown) + .clear-tag-filter-btn { display: block; }
                    #${uniqueId} .locallora-multiselect-tag { position: relative; }
                    #${uniqueId} .locallora-multiselect-tag-display { padding-right: 23px; cursor: pointer; display: flex; align-items: center; }
                    #${uniqueId} .load-preset-btn { max-width: 90px; text-overflow: ellipsis; overflow: hidden; }
                    #${uniqueId} .locallora-multiselect-arrow { position: absolute; right: 8px; top: 50%; transform: translateY(-50%); transition: transform 0.2s ease-in-out; font-size: 10px; pointer-events: none; }
                    #${uniqueId} .locallora-multiselect-arrow.open { transform: translateY(-50%) rotate(180deg); }
                    #${uniqueId} .locallora-multiselect-tag-dropdown { display: none; position: absolute; top: 100%; right: 0; width: 230px; background-color: #222; border: 1px solid #555; border-top: none; max-height: 200px; overflow-y: auto; z-index: 20; }
                    #${uniqueId} .locallora-multiselect-tag-dropdown label { display: block; padding: 4px 8px; overflow-wrap: anywhere; cursor: pointer; font-size: 12px; color: #ccc; }
                    #${uniqueId} .locallora-multiselect-tag-dropdown label:hover { background-color: #444; }

                    /* --- Presets --- */
                    #${uniqueId} .locallora-preset-container { position: relative; display: inline-block; margin-bottom: 0px; }
                    #${uniqueId} .preset-dropdown { display: none; position: absolute; background-color: #222; min-width: 160px; box-shadow: 0px 8px 16px 0px rgba(0,0,0,0.2); z-index: 20; border: 1px solid #555; right: 0; max-height: 180px; overflow: auto; }
                    #${uniqueId} .preset-dropdown a { color: #ccc; padding: 8px 12px; text-decoration: none; display: flex; justify-content: space-between; align-items: center; font-size: 12px; }
                    #${uniqueId} .preset-dropdown a:hover { background-color: #444; }
                    #${uniqueId} .delete-preset-btn { color: #ff6666; cursor: pointer; font-weight: bold; padding-left: 10px; }
                    #${uniqueId} .delete-preset-btn:hover { color: #ff0000; }
                    
                    /* Misc */
                    #${uniqueId} .locallora-container.gallery-collapsed :is(.locallora-gallery,.locallora-controls) { display: none; }
                </style>
                <div id="${uniqueId}" style="height: 100%;">
                    <div class="locallora-container">
                        <div class="locallora-selected-list">
                            <div class="locallora-controls-row">
                                <strong>Prompt</strong>
                                <span class="prompt-lora">请先选择 LoRA</span>
                                <button type="button" class="save-prompt" title="保存到当前 LoRA（Ctrl + Enter）" disabled>保存到 LoRA</button>
                                <button class="toggle-gallery-btn">收起图库</button>
                            </div>
                            <textarea class="prompt-input" rows="2" disabled aria-label="Prompt" placeholder="选择 LoRA 后输入提示词"></textarea>
                        </div>
                        <div class="locallora-controls">
                            <div class="locallora-controls-row">
                                <input type="text" class="search-input" placeholder="搜索 LoRA 名称…" aria-label="搜索 LoRA">
                                <select class="folder-filter-select" title="选择文件夹">
                                    <option value="">全部文件夹</option>
                                </select>
                                <select class="sort-order-select" title="排序方式">
                                    <option value="name">名称 A–Z</option>
                                    <option value="date_desc">最新优先</option>
                                    <option value="date_asc">最早优先</option>
                                </select>
                                <button class="more-btn" aria-expanded="false" title="标签筛选、预设和选择操作">更多 ▾</button>
                            </div>
                            <div class="locallora-metadata-editor">
                                <div class="locallora-controls-row">
                                    <label style="font-size:12px;">标签 (<span class="selected-count">0</span>):</label>
                                    <div class="tag-editor-list lora-card-tags" style="flex-grow:1;"></div>
                                    <input type="text" class="tag-editor-input" placeholder="添加标签" style="width: 100px;">
                                </div>
                                <div class="locallora-controls-row trigger-editor-row" style="display:none;">
                                    <label style="font-size:12px;">触发词</label>
                                    <input type="text" class="trigger-editor-input" placeholder="输入触发词，回车保存" style="flex-grow: 1;">
                                </div>
                                <div class="locallora-controls-row url-editor-row" style="display:none;">
                                    <label style="font-size:12px;">链接</label>
                                    <input type="text" class="url-editor-input" placeholder="输入下载链接，回车保存" style="flex-grow: 1;">
                                </div>
                            </div>

                            <div class="locallora-controls-row more-row" hidden>
                                <button class="tag-filter-mode-btn" title="切换匹配任一或全部标签">OR</button>
                                <div class="tag-filter-input-wrapper">
                                    <input type="text" class="tag-filter-input" placeholder="按标签筛选">
                                    <button class="clear-tag-filter-btn" title="清除标签筛选">✖</button>
                                </div>
                                <div class="locallora-multiselect-tag">
                                    <div class="locallora-multiselect-tag-display">
                                        选择标签
                                        <span class="locallora-multiselect-arrow">▼</span>
                                    </div>
                                    <div class="locallora-multiselect-tag-dropdown"></div>
                                </div>
                                <button class="save-preset-btn">保存预设</button>
                                <div class="locallora-preset-container">
                                    <button class="load-preset-btn">载入预设 ▾</button>
                                    <div class="preset-dropdown"></div>
                                </div>
                                <button class="toggle-all-btn">停用</button>
                                <button class="clear-all-btn">清空</button>
                            </div>
                        </div>
                        <div class="locallora-gallery"><p>正在加载…</p></div>
                    </div>
                </div>
            `;
            
            const mainContainer = widgetContainer.querySelector(".locallora-container");
            const selectedListEl = widgetContainer.querySelector(".locallora-selected-list");
            const galleryEl = widgetContainer.querySelector(".locallora-gallery");
            const searchInput = widgetContainer.querySelector(".search-input");
            const metadataEditor = widgetContainer.querySelector(".locallora-metadata-editor");
            const tagEditorList = widgetContainer.querySelector(".tag-editor-list");
            const tagEditorInput = widgetContainer.querySelector(".tag-editor-input");
            const triggerEditorRow = widgetContainer.querySelector(".trigger-editor-row");
            const triggerEditorInput = widgetContainer.querySelector(".trigger-editor-input");
            const urlEditorRow = widgetContainer.querySelector(".url-editor-row");
            const urlEditorInput = widgetContainer.querySelector(".url-editor-input");
            const tagFilterInput = widgetContainer.querySelector(".tag-filter-input");
            const multiSelectTagContainer = widgetContainer.querySelector(".locallora-multiselect-tag");
            const multiSelectTagDisplay = multiSelectTagContainer.querySelector(".locallora-multiselect-tag-display");
            const multiSelectTagDropdown = multiSelectTagContainer.querySelector(".locallora-multiselect-tag-dropdown");
            const tagFilterModeBtn = widgetContainer.querySelector(".tag-filter-mode-btn");
            const toggleGalleryBtn = widgetContainer.querySelector(".toggle-gallery-btn");
            const selectedCountEl = widgetContainer.querySelector(".selected-count");
            const clearTagFilterBtn = widgetContainer.querySelector(".clear-tag-filter-btn");
            const folderFilterSelect = widgetContainer.querySelector(".folder-filter-select");
            const sortOrderSelect = widgetContainer.querySelector(".sort-order-select");
            const savePresetBtn = widgetContainer.querySelector(".save-preset-btn");
            const loadPresetBtn = widgetContainer.querySelector(".load-preset-btn");
            const presetDropdown = widgetContainer.querySelector(".preset-dropdown");

            const moreBtn = widgetContainer.querySelector(".more-btn");
            const moreRow = widgetContainer.querySelector(".more-row");
            const toggleSelection = widgetContainer.querySelector(".toggle-all-btn");
            const clearSelection = widgetContainer.querySelector(".clear-all-btn");
            const setMoreOpen = (open) => {
                moreRow.hidden = !open;
                moreBtn.setAttribute("aria-expanded", String(open));
                moreBtn.textContent = open ? "收起 ▴" : tagFilterInput.value ? "已筛选 ▾" : "更多 ▾";
            };
            moreBtn.addEventListener("click", () => setMoreOpen(moreRow.hidden));

            const saveStateAndFetch = () => {
                const stateToSave = {
                    filter_tag: tagFilterInput.value,
                    filter_mode: tagFilterModeBtn.textContent,
                    filter_folder: folderFilterSelect.value,
                    sort_order: sortOrderSelect.value
                };
                LocalLoraOnlyGalleryNode.setUiState(this.id, this.properties.lora_gallery_unique_id, stateToSave);
                fetchAndRender(false);
            };

            const updatePresetButtonText = (presetName = null) => {
                loadPresetBtn.textContent = presetName ? `${presetName} ▾` : "载入预设 ▾";
                loadPresetBtn.title = presetName ? `当前预设 ${presetName}` : "载入预设";
            };

            galleryEl.addEventListener('scroll', () => {
                if (this.isLoading || this.currentPage >= this.totalPages) return;
                const { scrollTop, scrollHeight, clientHeight } = galleryEl;
                if (scrollHeight - scrollTop - clientHeight < 400) {
                    fetchAndRender(true);
                }
            });

            const updateSelection = () => {
                const serializableData = this.loraData.map(({ element, ...rest }) => rest);
                const selectionJson = JSON.stringify(serializableData);

                this.setProperty("selection_data", selectionJson);
                const widget = this.widgets.find(w => w.name === "selection_data");
                if (widget) widget.value = selectionJson;

                LocalLoraOnlyGalleryNode.setUiState(this.id, this.properties.lora_gallery_unique_id, { 
                    is_collapsed: mainContainer.classList.contains("gallery-collapsed"),
                    lora_stack: serializableData 
                });
            };
            
            const promptInput = selectedListEl.querySelector(".prompt-input");
            const promptName = selectedListEl.querySelector(".prompt-lora");
            const savePrompt = selectedListEl.querySelector(".save-prompt");
            const shortName = name => name.split(/[\\/]/).pop().replace(/\.safetensors$/i, "");
            const selectedLora = () => this.loraData.findLast(item => item.on !== false && item.lora);
            const renderSelectedList = () => {
                const item = selectedLora();
                const name = item?.lora || this.loraData.at(-1)?.lora;
                promptName.textContent = name ? shortName(name) + (item ? "" : "（已停用）") : "请先选择 LoRA";
                promptName.title = name || "";
                promptInput.placeholder = item ? "输入自定义提示词…" : "选择并启用 LoRA 后输入提示词";
                toggleSelection.textContent = item ? "停用" : "启用";
                toggleSelection.disabled = clearSelection.disabled = savePresetBtn.disabled = !name;
                promptInput.disabled = savePrompt.disabled = !item;
                promptInput.value = item?.prompt || "";
                savePrompt.textContent = "保存到 LoRA";
            };

            promptInput.addEventListener("input", () => {
                const item = selectedLora();
                if (!item) return;
                item.prompt = promptInput.value;
                savePrompt.textContent = "保存到 LoRA";
                selectionWidget.value = JSON.stringify(this.loraData);
                this.setProperty("selection_data", selectionWidget.value);
            });
            promptInput.addEventListener("change", updateSelection);
            promptInput.addEventListener("keydown", (e) => {
                e.stopPropagation();
                if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                    e.preventDefault();
                    savePrompt.click();
                }
            });
            savePrompt.addEventListener("click", async () => {
                const item = selectedLora();
                if (!item) return;
                const prompt = promptInput.value;
                savePrompt.disabled = true;
                const saved = await LocalLoraOnlyGalleryNode.updateMetadata(item.lora, { prompt });
                if (saved) {
                    const entry = this.availableLoras.find(lora => lora.name === item.lora);
                    if (entry) entry.prompt = prompt;
                }
                if (item !== selectedLora()) return;
                savePrompt.disabled = false;
                if (promptInput.value === prompt) savePrompt.textContent = saved ? "已保存" : "保存失败，重试";
            });

            const showLoraInfo = async (loraName) => {
                if (!loraName) {
                    alert("No LoRA selected!");
                    return;
                }
                try {
                    const infoDialog = new RgthreeLoraInfoDialog(loraName).show();

                } catch (error) {
                    console.error("Failed to load rgthree dialog:", error);
                    alert(
                        `Selected LoRA: ${loraName}\n\n` +
                        `(Could not load rgthree-comfy info dialog. Make sure rgthree-comfy is installed.)\n` +
                        `Error: ${error.message}`
                    );
                }                
            };

            const syncWithCivitai = async (loraName, card) => {
                const syncBtn = card.querySelector('.sync-civitai-btn');
                syncBtn.textContent = '🔄';
                syncBtn.classList.add('loading');
            
                try {
                    const response = await api.fetchApi("/wzq/localloragallery/sync_civitai", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ lora_name: loraName }),
                    });
            
                    if (!response.ok) {
                        const errorData = await response.json();
                        throw new Error(errorData.message || `HTTP error! status: ${response.status}`);
                    }
            
                    const result = await response.json();
            
                    if (result.status === 'ok' && result.metadata) {
                        const { preview_url, preview_type, trigger_words, download_url, tags } = result.metadata;
                        
                        const loraInDataSource = this.availableLoras.find(l => l.name === loraName);
                        if (loraInDataSource) {
                            loraInDataSource.preview_url = preview_url || '';
                            loraInDataSource.preview_type = preview_type || 'none';
                            loraInDataSource.trigger_words = trigger_words || '';
                            loraInDataSource.download_url = download_url || '';
                            loraInDataSource.tags = tags || [];
                        }
                        
                        const mediaContainer = card.querySelector('.locallora-media-container');
                        if (preview_type === 'video' && preview_url) {
                            mediaContainer.innerHTML = `<video muted loop playsinline preload="metadata" src="${getCachedMediaUrl(preview_url)}"></video>`;
                            const video = mediaContainer.querySelector('video');
                            enforceMutedVideo(video);
                            card.addEventListener('mouseenter', () => video.play().catch(e => {}));
                            card.addEventListener('mouseleave', () => { video.pause(); video.currentTime = 0; });
                        } else if (preview_type === 'image' && preview_url) {
                            mediaContainer.innerHTML = `<img src="${getCachedMediaUrl(preview_url)}">`;
                        } else {
                            mediaContainer.replaceChildren();
                        }

                        const triggerEl = card.querySelector('.lora-card-triggers');
                        if(triggerEl) {
                           triggerEl.textContent = trigger_words || '';
                           triggerEl.title = trigger_words || '';
                        }
                        card.dataset.triggerWords = trigger_words || '';
                        card.dataset.downloadUrl = download_url || '';
                        card.dataset.tags = (tags || []).join(',');
                        
                        const oldLinkBtn = card.querySelector('.lora-card-link-btn');
                        if(oldLinkBtn) oldLinkBtn.remove();
                        if(download_url){
                            const linkBtn = document.createElement('a');
                            linkBtn.href = download_url;
                            linkBtn.target = '_blank';
                            linkBtn.className = 'card-btn lora-card-link-btn';
                            linkBtn.title = '打开下载页';
                            linkBtn.innerHTML = '🔗';
                            linkBtn.addEventListener('click', e => e.stopPropagation());
                            card.prepend(linkBtn);
                        }
                        
                        renderCardTags(card);
                        await loadAllTags();
                    } else {
                       throw new Error(result.message || 'Sync failed');
                    }
            
                } catch (error) {
                    console.error("LocalLoraGallery: Failed to sync with Civitai:", error);
                    syncBtn.textContent = '❌';
                    setTimeout(() => syncBtn.textContent = '☁️', 2000);
                } finally {
                    syncBtn.classList.remove('loading');
                    if(syncBtn.textContent !== '❌') syncBtn.textContent = '☁️';
                }
            };

            const renderGallery = (append = false) => {
                if (!append) galleryEl.innerHTML = "";
                const nameFilter = searchInput.value.toLowerCase();
                const lorasToRender = this.availableLoras.filter(lora => lora.name.toLowerCase().includes(nameFilter));
                const existingCardNames = new Set(Array.from(galleryEl.querySelectorAll('.locallora-lora-card')).map(c => c.dataset.loraName));

                lorasToRender.forEach(lora => {
                    if (append && existingCardNames.has(lora.name)) return;
                    
                    const card = document.createElement("div");
                    card.className = "locallora-lora-card";
                    card.dataset.loraName = lora.name;
                    card.dataset.tags = lora.tags.join(',');
                    card.dataset.triggerWords = lora.trigger_words;
                    card.dataset.downloadUrl = lora.download_url;
                    card.title = lora.name;

                    let mediaHTML = '';
                    const previewUrl = lora.preview_url;

                    if (lora.preview_type === 'video' && previewUrl) {
                        mediaHTML = `<video muted loop playsinline preload="metadata" src="${getCachedMediaUrl(previewUrl)}"></video>`;
                    } else if (previewUrl) {
                        mediaHTML = `<img src="${getCachedMediaUrl(previewUrl)}" loading="lazy">`;
                    }
                    
                    const linkBtnHTML = lora.download_url ? `<a href="${lora.download_url}" target="_blank" class="card-btn lora-card-link-btn" title="打开下载页">🔗</a>` : '';

                    card.innerHTML = `
                        <div class="card-btn sync-civitai-btn" title="从 Civitai 同步">☁️</div>
                        ${linkBtnHTML}
                        <div class="locallora-media-container">${mediaHTML}</div>
                        <div class="locallora-lora-card-info">
                            <p></p>
                            <div class="lora-card-triggers"></div>
                            <div class="lora-card-tags"></div>
                        </div>
                        <div class="card-btn edit-tags-btn">✏️</div>
                    `;

                    card.querySelector("p").textContent = shortName(lora.name);
                    const triggers = card.querySelector(".lora-card-triggers");
                    triggers.title = triggers.textContent = lora.trigger_words || "";
                    const media = card.querySelector("img, video");
                    if (media) media.onerror = () => media.remove();
                    galleryEl.appendChild(card);
                    
                    card.querySelector(".lora-card-link-btn")?.addEventListener("click", e => e.stopPropagation());
                    card.querySelector(".sync-civitai-btn").addEventListener("click", e => {
                        e.stopPropagation();
                        syncWithCivitai(lora.name, card);
                    });

                    if (this.loraData.some(item => item.lora === lora.name)) card.classList.add("selected-flow");
                    if (this.selectedCardsForEditing.has(card)) card.classList.add("selected-edit");

                    renderCardTags(card);
                    
                    if (lora.preview_type === 'video') {
                        const video = card.querySelector('video');
                        if (video) {
                            enforceMutedVideo(video);
                            card.addEventListener('mouseenter', () => video.play().catch(e => {}));
                            card.addEventListener('mouseleave', () => { video.pause(); video.currentTime = 0; });
                        }
                    }

                    card.addEventListener("click", () => {
                        const loraName = card.dataset.loraName;
                        this.loraData = [];                       
                        document.querySelectorAll(`#${uniqueId} .locallora-lora-card.selected-flow`).forEach(c => {
                            if(c !== card){
                               c.classList.remove("selected-flow");
                            }
                        });
                        const flowstate = card.classList.toggle("selected-flow");
                        if(flowstate){
                           this.loraData.push({ on: true, lora: loraName, prompt: lora.prompt || "", strength: 1.0, strength_clip: 1.0, use_trigger: true });
                        }
                        
                        renderSelectedList();
                        updateSelection();
                        updatePresetButtonText(null);
                    });

                    card.addEventListener("dblclick", () => {
                        const loraName = card.dataset.loraName;
                        this.loraData = [];
                        this.loraData.push({ on: true, lora: loraName, prompt: lora.prompt || "", strength: 1.0, strength_clip: 1.0, use_trigger: true });
                        renderSelectedList();
                        updateSelection();
                        updatePresetButtonText(null);                       
                        document.querySelectorAll(`#${uniqueId} .locallora-lora-card.selected-flow`).forEach(c => {
                            if(c !== card){
                               c.classList.remove("selected-flow");                                
                            }
                        });
                        card.classList.add("selected-flow");
                        showLoraInfo(loraName);
                    });

                    const editBtn = card.querySelector(".edit-tags-btn");
                    editBtn.addEventListener("click", (e) => {
                        e.stopPropagation();
                    
                        if (e.ctrlKey) {
                            if (this.selectedCardsForEditing.has(card)) {
                                this.selectedCardsForEditing.delete(card);
                                card.classList.remove("selected-edit");
                            } else {
                                this.selectedCardsForEditing.add(card);
                                card.classList.add("selected-edit");
                            }
                        } else {
                            if (this.selectedCardsForEditing.has(card) && this.selectedCardsForEditing.size === 1) {
                                this.selectedCardsForEditing.clear();
                                card.classList.remove("selected-edit");
                            } else {
                                document.querySelectorAll(`#${uniqueId} .locallora-lora-card.selected-edit`).forEach(c => c.classList.remove("selected-edit"));
                                this.selectedCardsForEditing.clear();
                                
                                this.selectedCardsForEditing.add(card);
                                card.classList.add("selected-edit");
                            }
                        }
                    
                        renderMetadataEditor();
                    });
                });
            };

            const debounce = (func, delay) => {
                let timeoutId;
                return (...args) => {
                    clearTimeout(timeoutId);
                    timeoutId = setTimeout(() => {
                        func.apply(this, args);
                    }, delay);
                };
            };
            
            let refreshPending = false;
            const fetchAndRender = async (append = false, folder = folderFilterSelect.value) => {
                if (this.isLoading) {
                    if (!append) refreshPending = true;
                    return;
                }
                const pageToFetch = append ? this.currentPage + 1 : 1;
                if (append && pageToFetch > this.totalPages) return;

                const currentSearchTerm = searchInput ? searchInput.value.trim() : "";

                const { loras, folders } = await LocalLoraOnlyGalleryNode.getLoras.call(
                    this, 
                    tagFilterInput.value, 
                    tagFilterModeBtn.textContent, 
                    folder,
                    pageToFetch, 
                    this.loraData.map(item => item.lora),
                    currentSearchTerm,
                    sortOrderSelect.value
                );

                if (refreshPending) {
                    refreshPending = false;
                    await fetchAndRender(false);
                    return;
                }

                if (append) {
                    const existingNames = new Set(this.availableLoras.map(l => l.name));
                    this.availableLoras.push(...(loras || []).filter(l => !existingNames.has(l.name)));
                } else {
                    this.availableLoras = loras || [];
                    if (!foldersRendered && folders && folders.length > 0) renderFolders(folders, folder);
                    if (folder && !folderFilterSelect.value && folders?.length) return fetchAndRender(false, "");
                    galleryEl.scrollTop = 0;
                }
                renderGallery(append);
            };

            const handleTagSelectionChange = () => {
                const selectedTags = Array.from(multiSelectTagDropdown.querySelectorAll('input:checked')).map(cb => cb.value);
                tagFilterInput.value = selectedTags.join(',');
                saveStateAndFetch();
            };

            const loadAllTags = async () => {
                try {
                    const response = await api.fetchApi("/wzq/localloragallery/get_all_tags");
                    const data = await response.json();
                    multiSelectTagDropdown.innerHTML = '';
                    if (data.tags) {
                        const selectedTags = new Set(tagFilterInput.value.split(","));
                        data.tags.forEach(tag => {
                            const label = document.createElement('label');
                            const checkbox = document.createElement('input');
                            checkbox.type = 'checkbox';
                            checkbox.value = tag;
                            checkbox.checked = selectedTags.has(tag);
                            checkbox.addEventListener('change', handleTagSelectionChange);
                            label.append(checkbox, ` ${tag}`);
                            multiSelectTagDropdown.appendChild(label);
                        });
                    }
                } catch(e) { console.error("LocalLoraGallery: Failed to load all tags:", e); }
            };

            let foldersRendered = false;
            const renderFolders = (folders, currentVal) => {
                if (foldersRendered) return;
                folderFilterSelect.innerHTML = `<option value="">全部文件夹</option>`;
                folders.forEach(folder => {
                    const option = document.createElement('option');
                    option.value = folder;
                    option.textContent = folder === "." ? "Root" : folder.replaceAll('\\', '/');
                    folderFilterSelect.appendChild(option);
                });
                folderFilterSelect.value = currentVal;
                if (folders.length > 0) foldersRendered = true;
            };

            const renderPresets = (presets) => {
                presetDropdown.innerHTML = '';
                for (const name in presets) {
                    const presetLink = document.createElement('a');
                    presetLink.href = '#';
                    presetLink.dataset.presetName = name;

                    const nameSpan = document.createElement('span');
                    nameSpan.textContent = name;
                    presetLink.appendChild(nameSpan);

                    const deleteBtn = document.createElement('span');
                    deleteBtn.className = 'delete-preset-btn';
                    deleteBtn.textContent = '✖';
                    deleteBtn.title = 'Delete Preset';
                    deleteBtn.onclick = async (e) => {
                        e.stopPropagation();
                        e.preventDefault();
                        if (confirm(`删除预设“${name}”？`)) {
                            const res = await api.fetchApi("/wzq/localloragallery/delete_preset", {
                                method: "POST", headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({ name }),
                            });
                            const data = await res.json();
                            renderPresets(data.presets);
                        }
                    };
                    presetLink.appendChild(deleteBtn);
                    
                    presetLink.onclick = (e) => {
                        e.preventDefault();
                        this.loraData = JSON.parse(JSON.stringify(presets[name]));

                        renderSelectedList();

                        setTimeout(() => {
                            const HEADER_HEIGHT = 90;
                            const controlsEl = widgetContainer.querySelector(".locallora-controls");
                            const requiredTopHeight = selectedListEl.scrollHeight + controlsEl.offsetHeight;

                            if (mainContainer.classList.contains("gallery-collapsed")) {
                                this.size[1] = requiredTopHeight + HEADER_HEIGHT;
                            } else {
                                const galleryHeight = galleryEl.clientHeight;
                                const newTotalHeight = requiredTopHeight + galleryHeight + HEADER_HEIGHT;

                                if (newTotalHeight > this.size[1]) {
                                    this.size[1] = newTotalHeight;
                                    this.expandedHeight = newTotalHeight;
                                }
                            }
                            this.setDirtyCanvas(true, true);
                        }, 0);

                        updateSelection();
                        fetchAndRender(false);
                        presetDropdown.style.display = 'none';

                        updatePresetButtonText(name);
                    };
                    presetDropdown.appendChild(presetLink);
                }
            };
            
            const loadPresets = async () => {
                try {
                    const res = await api.fetchApi("/wzq/localloragallery/get_presets");
                    const presets = await res.json();
                    renderPresets(presets);
                } catch (e) { console.error("LocalLoraGallery: Failed to load presets", e); }
            };

            const renderMetadataEditor = () => {
                selectedCountEl.textContent = this.selectedCardsForEditing.size;

                if (this.selectedCardsForEditing.size === 0) {
                    metadataEditor.classList.remove("visible");
                    return;
                }

                tagEditorList.innerHTML = "";
                const allTags = Array.from(this.selectedCardsForEditing).map(card => card.dataset.tags ? card.dataset.tags.split(',').filter(Boolean) : []);
                const commonTags = allTags.reduce((a, b) => a.filter(c => b.includes(c)));
                
                commonTags.forEach(tag => {
                    const tagEl = document.createElement("span");
                    tagEl.className = "tag";
                    tagEl.textContent = tag;
                    const removeEl = document.createElement("span");
                    removeEl.className = "remove-tag";
                    removeEl.textContent = "ⓧ";
                    removeEl.onclick = async (e) => {
                        e.stopPropagation();
                        const updatePromises = Array.from(this.selectedCardsForEditing).map(async (card) => {
                            const loraName = card.dataset.loraName;
                            const tags = card.dataset.tags ? card.dataset.tags.split(',').filter(Boolean) : [];
                            const newTags = tags.filter(t => t !== tag);
                            
                            await LocalLoraOnlyGalleryNode.updateMetadata(loraName, { tags: newTags });

                            card.dataset.tags = newTags.join(',');
                            const loraInDataSource = this.availableLoras.find(lora => lora.name === loraName);
                            if (loraInDataSource) loraInDataSource.tags = newTags;
                            renderCardTags(card);
                        });
                        await Promise.all(updatePromises);
                        await loadAllTags();
                        renderMetadataEditor();
                    };
                    tagEl.appendChild(removeEl);
                    tagEditorList.appendChild(tagEl);
                });

                if (this.selectedCardsForEditing.size === 1) {
                    const selectedCard = Array.from(this.selectedCardsForEditing)[0];
                    triggerEditorInput.value = selectedCard.dataset.triggerWords || "";
                    triggerEditorRow.style.display = "flex";
                    urlEditorInput.value = selectedCard.dataset.downloadUrl || "";
                    urlEditorRow.style.display = "flex";
                } else {
                    triggerEditorRow.style.display = "none";
                    urlEditorRow.style.display = "none";
                }

                metadataEditor.classList.add("visible");
            };
            
            const renderCardTags = (card) => {
                const tagContainer = card.querySelector(".lora-card-tags");
                tagContainer.innerHTML = "";
                const tags = card.dataset.tags ? card.dataset.tags.split(',').filter(Boolean) : [];
                tags.forEach(tag => {
                    const tagEl = document.createElement("span");
                    tagEl.className = "tag";
                    tagEl.textContent = tag;
                    tagEl.addEventListener("click", (e) => {
                        e.stopPropagation();
                        tagFilterInput.value = tag;
                        setMoreOpen(true);
                        saveStateAndFetch();
                    });
                    tagContainer.appendChild(tagEl);
                });
            };
            
            this.initializeNode = async () => {
                let initialState = { 
                    is_collapsed: false, 
                    lora_stack: [],
                    filter_tag: "",
                    filter_mode: "OR",
                    filter_folder: "",
                    sort_order: "name"
                };
                try {
                    const res = await api.fetchApi(`/wzq/localloragallery/get_ui_state?node_id=${this.id}&gallery_id=${this.properties.lora_gallery_unique_id}`);
                    const loadedState = await res.json();
                    initialState = { ...initialState, ...loadedState };
                } catch(e) { 
                    console.error("LocalLoraGallery: Failed to get initial UI state.", e); 
                }

                if (this.isDeserialized) {
                    const widget = this.widgets.find(w => w.name === "selection_data");
                    if (widget && widget.value) {
                        try {
                            this.loraData = JSON.parse(widget.value);
                        } catch (e) {
                            this.loraData = [];
                        }
                    } else {
                        this.loraData = [];
                    }
                } else {
                    this.loraData = initialState.lora_stack || [];
                }

                const selectionJson = JSON.stringify(this.loraData);
                this.setProperty("selection_data", selectionJson);
                const widget = this.widgets.find(w => w.name === "selection_data");
                if (widget) widget.value = selectionJson;

                tagFilterInput.value = initialState.filter_tag;
                setMoreOpen(Boolean(tagFilterInput.value));
                sortOrderSelect.value = initialState.sort_order;
                if (initialState.filter_mode === "AND") {
                    tagFilterModeBtn.textContent = "AND";
                    tagFilterModeBtn.style.backgroundColor = "#D97706";
                } else {
                    tagFilterModeBtn.textContent = "OR";
                    tagFilterModeBtn.style.backgroundColor = "#555";
                }
                
                renderSelectedList();
                await Promise.all([loadPresets(), fetchAndRender(false, initialState.filter_folder)]);

                if (initialState.is_collapsed) {
                    setTimeout(() => {
                        const contentHeight = selectedListEl.scrollHeight;
                        this.size[1] = contentHeight + HEADER_HEIGHT;
                        mainContainer.classList.add("gallery-collapsed");
                        toggleGalleryBtn.textContent = "展开图库";
                        this.setDirtyCanvas(true, true);
                    }, 0);
                }

            };

            this.expandedHeight = this.size[1];

            const bindEventListeners = () => {
                document.addEventListener("keydown", (e) => {
                    if (e.key === "Escape") {
                        if (this.selectedCardsForEditing.size > 0) {
                            document.querySelectorAll(`#${uniqueId} .locallora-lora-card.selected-edit`).forEach(c => c.classList.remove("selected-edit"));
                            this.selectedCardsForEditing.clear();
                            renderMetadataEditor();
                        }
                    }
                });

                urlEditorInput.addEventListener("keydown", async (e) => {
                    if (e.key === 'Enter') {
                        e.preventDefault();
                        if (this.selectedCardsForEditing.size !== 1) return;

                        const selectedCard = Array.from(this.selectedCardsForEditing)[0];
                        const loraName = selectedCard.dataset.loraName;
                        const newUrl = urlEditorInput.value.trim();

                        await LocalLoraOnlyGalleryNode.updateMetadata(loraName, { download_url: newUrl });

                        selectedCard.dataset.downloadUrl = newUrl;
                        const loraInDataSource = this.availableLoras.find(l => l.name === loraName);
                        if (loraInDataSource) loraInDataSource.download_url = newUrl;
                        
                        let linkBtn = selectedCard.querySelector('.lora-card-link-btn');
                        if (newUrl) {
                            if (!linkBtn) {
                                linkBtn = document.createElement('a');
                                linkBtn.className = 'card-btn lora-card-link-btn';
                                linkBtn.title = '打开下载页';
                                linkBtn.innerHTML = '🔗';
                                linkBtn.target = '_blank';
                                linkBtn.addEventListener("click", (e) => e.stopPropagation());
                                selectedCard.prepend(linkBtn);
                            }
                            linkBtn.href = newUrl;
                        } else if (linkBtn) {
                            linkBtn.remove();
                        }

                        const originalColor = urlEditorInput.style.backgroundColor;
                        urlEditorInput.style.backgroundColor = "#2a5";
                        setTimeout(() => { urlEditorInput.style.backgroundColor = ""; }, 500);
                    }
                });

                triggerEditorInput.addEventListener("keydown", async (e) => {
                    if (e.key === 'Enter') {
                        e.preventDefault();
                        if (this.selectedCardsForEditing.size !== 1) return;

                        const selectedCard = Array.from(this.selectedCardsForEditing)[0];
                        const loraName = selectedCard.dataset.loraName;
                        const newTriggers = triggerEditorInput.value.trim();

                        await LocalLoraOnlyGalleryNode.updateMetadata(loraName, { trigger_words: newTriggers });

                        selectedCard.dataset.triggerWords = newTriggers;
                        const loraInDataSource = this.availableLoras.find(l => l.name === loraName);
                        if (loraInDataSource) loraInDataSource.trigger_words = newTriggers;
                        
                        const triggerDisplayEl = selectedCard.querySelector('.lora-card-triggers');
                        if(triggerDisplayEl) {
                            triggerDisplayEl.textContent = newTriggers || '';
                            triggerDisplayEl.title = newTriggers;
                        }
                        
                        const originalColor = triggerEditorInput.style.backgroundColor;
                        triggerEditorInput.style.backgroundColor = "#2a5";
                        setTimeout(() => { triggerEditorInput.style.backgroundColor = ""; }, 500);
                    }
                });
                
                tagEditorInput.addEventListener("keydown", async (e) => {
                    if (e.key === 'Enter' && tagEditorInput.value.trim()) {
                        e.preventDefault();
                        const newTag = tagEditorInput.value.trim();
                        if (newTag) {
                            const updatePromises = Array.from(this.selectedCardsForEditing).map(async (card) => {
                                const loraName = card.dataset.loraName;
                                const tags = card.dataset.tags ? card.dataset.tags.split(',').filter(Boolean) : [];
                                
                                if (!tags.includes(newTag)) {
                                    tags.push(newTag);
                                    await LocalLoraOnlyGalleryNode.updateMetadata(loraName, { tags: tags });
                                    card.dataset.tags = tags.join(',');
                                    const loraInDataSource = this.availableLoras.find(lora => lora.name === loraName);
                                    if (loraInDataSource) loraInDataSource.tags = [...tags];
                                    renderCardTags(card);
                                }
                            });
                            await Promise.all(updatePromises);
                            await loadAllTags();
                            renderMetadataEditor();
                            e.target.value = "";
                        }
                    }
                });

                clearTagFilterBtn.addEventListener("click", () => {
                    tagFilterInput.value = "";
                    multiSelectTagDropdown.querySelectorAll('input:checked').forEach(cb => cb.checked = false);
                    saveStateAndFetch();
                });

                clearSelection.addEventListener("click", () => {
                    this.loraData = [];
                    if (mainContainer.classList.contains("gallery-collapsed")) {
                        setTimeout(() => {
                            const contentHeight = selectedListEl.scrollHeight;
                            this.size[1] = contentHeight + HEADER_HEIGHT;
                            this.setDirtyCanvas(true, true);
                        }, 0);
                    }
                    fetchAndRender(false);
                    renderSelectedList();
                    updateSelection();
                    updatePresetButtonText(null);
                });
                
                folderFilterSelect.addEventListener("change", saveStateAndFetch);
                sortOrderSelect.addEventListener("change", saveStateAndFetch);

                tagFilterModeBtn.addEventListener("click", () => {
                    if (tagFilterModeBtn.textContent === "OR") {
                        tagFilterModeBtn.textContent = "AND";
                        tagFilterModeBtn.style.backgroundColor = "#D97706";
                    } else {
                        tagFilterModeBtn.textContent = "OR";
                        tagFilterModeBtn.style.backgroundColor = "#555";
                    }
                    saveStateAndFetch();
                });
              
                savePresetBtn.addEventListener("click", async () => {
                    const presetName = prompt("请输入预设名称", "");
                    if (presetName && this.loraData.length > 0) {
                        const res = await api.fetchApi("/wzq/localloragallery/save_preset", {
                            method: "POST", headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({ name: presetName, data: this.loraData }),
                        });
                        const data = await res.json();
                        renderPresets(data.presets);
                    }
                });

                loadPresetBtn.addEventListener("click", (e) => {
                    e.stopPropagation();
                    presetDropdown.style.display = presetDropdown.style.display === 'block' ? 'none' : 'block';
                });

                toggleGalleryBtn.addEventListener("click", () => {
                    const isCollapsing = !mainContainer.classList.contains("gallery-collapsed");
                    
                    if (isCollapsing) {
                        this.expandedHeight = this.size[1];
                        const contentHeight = selectedListEl.scrollHeight;
                        this.size[1] = contentHeight + HEADER_HEIGHT;
                        mainContainer.classList.add("gallery-collapsed");
                        toggleGalleryBtn.textContent = "展开图库";
                    } else {
                        this.size[1] = this.expandedHeight;
                        mainContainer.classList.remove("gallery-collapsed");
                        toggleGalleryBtn.textContent = "收起图库";
                    }
                    
                    LocalLoraOnlyGalleryNode.setUiState(this.id, this.properties.lora_gallery_unique_id, { 
                        is_collapsed: isCollapsing,
                        lora_stack: this.loraData.map(({ element, ...rest }) => rest)
                    });
                    app.graph.setDirty(true);
                });

                toggleSelection.addEventListener("click", () => {
                    const allOn = this.loraData.every(item => item.on);
                    this.loraData.forEach(item => item.on = !allOn);
                    renderSelectedList();
                    updateSelection();
                });

                searchInput.addEventListener("input", debounce(() => fetchAndRender(false), 160));

                tagFilterInput.addEventListener("keydown", (e) => { if(e.key === 'Enter') saveStateAndFetch(); });
                
                const arrow = multiSelectTagContainer.querySelector('.locallora-multiselect-arrow');
                multiSelectTagDisplay.addEventListener('click', () => {
                    const isVisible = multiSelectTagDropdown.style.display === 'block';
                    multiSelectTagDropdown.style.display = isVisible ? 'none' : 'block';
                    arrow.classList.toggle('open', !isVisible);
                    if (!isVisible && !multiSelectTagDropdown.childElementCount) {
                        multiSelectTagDropdown.textContent = "加载标签中…";
                        loadAllTags();
                    }
                });

                document.addEventListener('click', (e) => {
                    if (!multiSelectTagContainer.contains(e.target)) {
                        multiSelectTagDropdown.style.display = 'none';
                        arrow.classList.remove('open');
                    }
                    if (presetDropdown && !loadPresetBtn.contains(e.target) && !presetDropdown.contains(e.target)) {
                       presetDropdown.style.display = 'none';
                    }
                });
            };

            const fitHeight = () => {
                if (!widgetContainer) return;

                const size = node_instance.size; 

                let topOffset = widgetContainer.offsetTop;

                if (topOffset < 20) {
                    const baseHeader = 60;
                    const extraInputHeight = node_instance.isModelOnly ? 0 : 20; 
                    
                    topOffset += (baseHeader + extraInputHeight);
                }

                const bottomPadding = 20;
                
                let targetHeight = size[1] - topOffset - bottomPadding;
                
                if (targetHeight < 0) targetHeight = 0;

                window.requestAnimationFrame(() => {
                    widgetContainer.style.height = targetHeight + "px";
                    widgetContainer.style.width = "100%";
                });
            };

            this.onResize = function(size) {
                const controlsEl = widgetContainer.querySelector(".locallora-controls");
                let calculatedMinHeight = selectedListEl.scrollHeight + (controlsEl?.offsetHeight || 0) + HEADER_HEIGHT;
                
                if (!mainContainer.classList.contains("gallery-collapsed")) {
                    calculatedMinHeight += 300; 
                    this.expandedHeight = Math.max(size[1], calculatedMinHeight);
                }
                
                if (size[1] < calculatedMinHeight) size[1] = calculatedMinHeight;
                if (size[0] < MIN_NODE_WIDTH) size[0] = MIN_NODE_WIDTH;

                fitHeight();
            };

            bindEventListeners();
            
            setTimeout(async () => {
                await this.initializeNode();
                fitHeight();
                requestAnimationFrame(() => fitHeight());
            }, 1);

            return result;
        };
    }
};

app.registerExtension({
    name: "LocalLoraOnlyGallery.GalleryUI",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name === "myLocalLoraOnlyGalleryxxx") {
            LocalLoraOnlyGalleryNode.setup(nodeType, nodeData);
        }
    },
});

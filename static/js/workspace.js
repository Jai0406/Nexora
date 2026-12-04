/**
 * workspace.js — Analytics Workspace ("The House Party Flow" + Instant Schema & Cache Restore)
 */
window.WorkspaceEngine = (function () {
    "use strict";

    const { esc, getValidColumns: extractValidCols, showToast, setBtnLoading, apiCall, setSidebarCollapsed, Progress, Bulb } = window.AppCore;
    const { buildFlatChartConfig } = window.ChartRenderer;

    const WS_STORAGE_KEY = "autoprofile_active_workspace_session";
    const PALETTE = ["#4f46e5", "#10b981", "#f59e0b", "#06b6d4", "#ec4899", "#8b5cf6", "#14b8a6", "#f43f5e", "#64748b", "#3b82f6"];

    const state = {
        uploadId: null,
        filename: "dataset.csv",
        isCleaned: false,
        isSaved: false,
        isRestoring: false,
        columnsProfile: {},
        blocks: new Map(),
        chartInstances: new Map(),
        blockSeq: 0,
        draggedCol: null,
        draggedGuestBlockId: null
    };

    // =========================================================================
    // 0. SMART AUTO-SCROLL ENGINE DURING DRAG
    // =========================================================================
    function handleCanvasDragAutoScroll(e) {
        if (!state.draggedGuestBlockId && !state.draggedCol) return;
        const canvas = document.getElementById("ws-canvas-area");
        if (!canvas) return;

        const rect = canvas.getBoundingClientRect();
        const mouseY = e.clientY;
        const threshold = 95;
        const maxSpeed = 18;

        if (mouseY < rect.top + threshold) {
            const ratio = Math.max(0.2, (rect.top + threshold - mouseY) / threshold);
            canvas.scrollTop -= Math.ceil(maxSpeed * ratio);
        } else if (mouseY > rect.bottom - threshold) {
            const ratio = Math.max(0.2, (mouseY - (rect.bottom - threshold)) / threshold);
            canvas.scrollTop += Math.ceil(maxSpeed * ratio);
        }
    }

    // =========================================================================
    // 1. LOBBY & ROOM NAVIGATION (NO UPLOAD BOX — ONLY ACTIVE UNSAVED CARD)
    // =========================================================================
    function syncLobbyState() {
        if (state.isRestoring) return;

        const navZone = document.getElementById("ws-nav-files-zone");
        const activeCard = document.getElementById("ws-active-session-card");
        const fnEl = document.getElementById("ws-session-filename");
        const stEl = document.getElementById("ws-session-status");
        const saveBtn = document.getElementById("btn-ws-save-lobby");

        const hasActiveSession = Boolean(state.uploadId && Object.keys(state.columnsProfile).length);
        const isUnsaved = hasActiveSession && !state.isSaved;

        if (activeCard) {
            activeCard.classList.toggle("hidden", !isUnsaved);
            if (fnEl) fnEl.textContent = state.filename;
            if (stEl) {
                stEl.textContent = "Unsaved Draft";
                stEl.style.background = "#fef3c7";
                stEl.style.color = "#b45309";
            }
            if (saveBtn) {
                saveBtn.style.display = "inline-block";
                saveBtn.textContent = "Save Session";
            }
        }

        // Identical to Data Profiler: Keep top box visible, grey it out & lock it when Unsaved Session is active!
        if (navZone) {
            navZone.style.opacity = isUnsaved ? "0.5" : "1";
            navZone.style.filter = isUnsaved ? "grayscale(1)" : "none";
            navZone.style.cursor = isUnsaved ? "not-allowed" : "pointer";
        }
    }

    function updateRoomBadges() {
        if (state.isRestoring) return;

        const fnEl = document.getElementById("ws-room-filename");
        const badgeEl = document.getElementById("ws-room-badge");
        const cleanEl = document.getElementById("ws-room-cleaned");
        const saveBtn = document.getElementById("btn-ws-save-room");

        if (fnEl) fnEl.textContent = state.filename;
        if (cleanEl) cleanEl.classList.toggle("hidden", !state.isCleaned);
        if (badgeEl) {
            badgeEl.textContent = state.isSaved ? "Saved Session ✓" : "Unsaved Draft";
            badgeEl.style.background = state.isSaved ? "#dcfce3" : "#fef3c7";
            badgeEl.style.color = state.isSaved ? "#15803d" : "#b45309";
        }
        if (saveBtn) {
            saveBtn.style.display = state.isSaved ? "none" : "inline-block";
            saveBtn.textContent = "Save Session";
        }
        syncLobbyState();
        saveSessionToStorage();
    }

    function saveSessionToStorage() {
        if (!state.uploadId) {
            sessionStorage.removeItem(WS_STORAGE_KEY);
            return;
        }
        try {
            sessionStorage.setItem(WS_STORAGE_KEY, JSON.stringify({
                uploadId: state.uploadId,
                filename: state.filename,
                isCleaned: state.isCleaned,
                isSaved: state.isSaved
            }));
        } catch (e) {}
    }

    function enterWorkspaceRoom() {
        setSidebarCollapsed(true, false, true);
        document.querySelectorAll(".content-section").forEach(s => s.classList.add("hidden"));
        document.getElementById("analytics-room-view")?.classList.remove("hidden");

        const bc = document.getElementById("breadcrumbs");
        if (bc) {
            bc.innerHTML = `
                <span class="breadcrumb-link" id="ws-bc-lobby">Nexora</span>
                <span class="breadcrumb-separator"> / </span>
                <span class="breadcrumb-static">Analytics Workspace</span>
                <span class="breadcrumb-separator"> / </span>
                <span class="current-page breadcrumb-sub">${esc(state.filename)}</span>
            `;
            document.getElementById("ws-bc-lobby")?.addEventListener("click", exitToWorkspaceLobby);
        }

        Bulb.setVisible(true);
        Bulb.setSection("Analytics Workspace");
        updateRoomBadges();
        setTimeout(resizeAllCharts, 80);
    }

    function exitToWorkspaceLobby() {
        setSidebarCollapsed(false, false, false);
        document.querySelectorAll(".nav-item").forEach(el => el.classList.remove("active"));
        document.getElementById("nav-analytics-workspace")?.classList.add("active");
        document.querySelectorAll(".content-section").forEach(s => s.classList.add("hidden"));
        document.getElementById("analytics-lobby-view")?.classList.remove("hidden");
        Bulb.setVisible(false);

        const bc = document.getElementById("breadcrumbs");
        if (bc) bc.innerHTML = `<span class="current-page">Analytics Workspace</span>`;
        syncLobbyState();
    }

    // =========================================================================
    // 2. DATA DICTIONARY PANE (25% vs 100% MATH)
    // =========================================================================
    const getValidColumns = () => extractValidCols(state.columnsProfile);
    
    function renderDataDictionary(searchQuery = "") {
        const listEl = document.getElementById("ws-col-list");
        if (!listEl) return;
        listEl.innerHTML = "";

        const q = searchQuery.trim().toLowerCase();
        const cols = getValidColumns();

        cols.filter(c => !q || c.toLowerCase().includes(q)).forEach(col => {
            const cType = state.columnsProfile[col]?.column_type || "categorical";
            const pill = document.createElement("div");
            pill.className = "ws-col-pill";
            pill.setAttribute("draggable", "true");
            pill.title = "Drag to X/Y shelf or click to add to active chart";
            pill.innerHTML = `
                <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(col)}</span>
                <span class="ws-type-tag ws-type-${esc(cType)}">${esc(cType.replace("free_text", "text"))}</span>
            `;
            pill.addEventListener("dragstart", (e) => {
                state.draggedCol = col;
                state.draggedGuestBlockId = null;
                e.dataTransfer.effectAllowed = "copy";
                e.dataTransfer.setData("text/plain", `col:${col}`);
            });
            pill.addEventListener("dragend", () => {
                state.draggedCol = null;
            });
            pill.addEventListener("click", () => {
                const lastBlock = Array.from(state.blocks.values()).pop();
                if (!lastBlock) return;
                assignColumnToBlock(lastBlock.id, col, "auto");
            });
            listEl.appendChild(pill);
        });
    }

    function toggleDataPane() {
        const pane = document.getElementById("ws-data-pane");
        if (!pane) return;
        pane.classList.toggle("pane-collapsed");
        setTimeout(resizeAllCharts, 300);
    }

    function resizeAllCharts() {
        state.chartInstances.forEach(inst => {
            try { inst.resize(); } catch (e) {}
        });
    }

    // =========================================================================
    // 3. THE SMART ENGINE MATRIX (DYNAMIC CHART DROPDOWN + AUTO-HIDE AGGREGATION)
    // =========================================================================
    function computeMatrixRule(block) {
        const xCols = block.xCols;
        const yCol = block.yCol;
        const xTypes = xCols.map(c => state.columnsProfile[c]?.column_type);
        const yType = yCol ? state.columnsProfile[yCol]?.column_type : null;

        if (xCols.length === 0) {
            return {
                aggVisible: false,
                granularityVisible: false,
                keywordVisible: false,
                hint: "Drop X & Y columns to unlock chart types",
                options: [{ val: "bar", label: "Select X/Y Columns..." }]
            };
        }

        if (xCols.length >= 2 && xTypes.every(t => t === "numeric") && !yCol) {
            return {
                aggVisible: false,
                granularityVisible: false,
                keywordVisible: false,
                hint: "Matrix: Multi-Numeric Correlation (Aggregation Hidden)",
                options: [
                    { val: "corr_heatmap", label: "Correlation Heatmap" },
                    { val: "bar", label: "Grouped Count Bar" }
                ]
            };
        }

        const firstX = xTypes[0];

        if (firstX === "free_text" && yCol) {
            return {
                aggVisible: false,
                granularityVisible: false,
                keywordVisible: true,
                hint: "Matrix: Free-Text Keyword Drilldown",
                options: [
                    { val: "drilldown_bar", label: "Keyword Drilldown Bar" },
                    { val: "pie", label: "Keyword Share Donut" }
                ]
            };
        }

        if (firstX === "numeric" && yType === "numeric") {
            const has4D = Boolean(block.colorCol || block.sizeCol);
            return {
                aggVisible: false,
                granularityVisible: false,
                keywordVisible: false,
                hint: has4D ? "Matrix: 4D Bubble Plot (Raw Points)" : "Matrix: Num x Num Scatter (Aggregation Hidden)",
                options: has4D
                    ? [{ val: "bubble", label: "Bubble Chart (4D)" }, { val: "scatter", label: "Scatterplot" }]
                    : [{ val: "scatter", label: "Scatterplot" }, { val: "line_raw", label: "Line Plot" }, { val: "bar", label: "Binned Barplot" }]
            };
        }

        if (xCols.length >= 2 && yType === "numeric") {
            return {
                aggVisible: true,
                granularityVisible: xTypes.includes("datetime"),
                keywordVisible: false,
                hint: "Matrix: Multi-Level Hierarchy x Numeric",
                options: [
                    { val: "treemap", label: "Treemap (Hierarchy)" },
                    { val: "sunburst", label: "Sunburst (Rings)" },
                    { val: "bar", label: "Hierarchy Barplot" }
                ]
            };
        }

        if (["categorical", "boolean"].includes(firstX) && ["categorical", "boolean"].includes(yType)) {
            return {
                aggVisible: false,
                granularityVisible: false,
                keywordVisible: false,
                hint: "Matrix: Cat x Cat Crosstab (Auto-Locked to Count)",
                options: [
                    { val: "crosstab_heatmap", label: "Crosstab Heatmap" },
                    { val: "crosstab_stacked", label: "Stacked Barplot" },
                    { val: "crosstab_clustered", label: "Clustered Barplot" }
                ]
            };
        }

        if (firstX === "datetime" && ["categorical", "boolean"].includes(yType)) {
            return {
                aggVisible: false,
                granularityVisible: true,
                keywordVisible: false,
                hint: "Matrix: Timeline x Category (Auto-Count)",
                options: [
                    { val: "date_cat_area", label: "Stacked Area Trend" },
                    { val: "date_cat_line", label: "Multi-Line Trend" }
                ]
            };
        }

        if (firstX === "datetime" && (yType === "numeric" || !yCol)) {
            return {
                aggVisible: Boolean(yCol),
                granularityVisible: true,
                keywordVisible: false,
                hint: "Matrix: Time-Series Trend",
                options: [
                    { val: "line", label: "Line Plot" },
                    { val: "area", label: "Area Chart" },
                    { val: "bar", label: "Barplot" }
                ]
            };
        }

        if (["categorical", "boolean"].includes(firstX) && yType === "numeric") {
            return {
                aggVisible: true,
                granularityVisible: false,
                keywordVisible: false,
                hint: "Matrix: Category x Numeric Metric (Aggregation Active)",
                options: [
                    { val: "bar", label: "Barplot" },
                    { val: "boxplot", label: "Boxplot (Min/IQR/Outliers)" },
                    { val: "pie", label: "Pie / Doughnut" },
                    { val: "line", label: "Line Plot" }
                ]
            };
        }

        return {
            aggVisible: false,
            granularityVisible: firstX === "datetime",
            keywordVisible: false,
            hint: `Matrix: Single Feature Frequency Count (${firstX})`,
            options: [
                { val: "bar", label: "Frequency Barplot (Count)" },
                { val: "pie", label: "Share Doughnut (Count)" },
                { val: "line", label: "Frequency Curve" }
            ]
        };
    }

    // =========================================================================
    // 4. PHASE A: CREATION (GHAR BANANA) & SHELF DRAG-DROP + QUICK SELECT
    // =========================================================================
    function createHostBlock(preset = null) {
        state.blockSeq++;
        const blockId = preset?.id || `ws-host-${state.blockSeq}`;
        const block = {
            id: blockId,
            xCols: preset?.xCols ? [...preset.xCols] : [],
            yCol: preset?.yCol || "",
            colorCol: preset?.colorCol || "",
            sizeCol: preset?.sizeCol || "",
            aggFunc: preset?.aggFunc || "sum",
            granularity: preset?.granularity || "M",
            chartType: preset?.chartType || "bar",
            keyword: preset?.keyword || "",
            title: preset?.title || `Chart #${state.blockSeq}`,
            chartSpec: preset?.chartSpec || null,
            tableData: preset?.tableData || null,
            slotOrder: preset?.slotOrder || null,
            guests: preset?.guests ? [...preset.guests] : []
        };
        state.blocks.set(blockId, block);

        const container = document.getElementById("ws-blocks-container");
        const blockEl = document.createElement("div");
        blockEl.className = "ws-host-block";
        blockEl.id = blockId;

        blockEl.innerHTML = `
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.75rem; flex-wrap: wrap; gap: 0.5rem;">
                <div style="display: flex; align-items: center; gap: 0.65rem; flex-wrap: wrap;">
                    <span style="font-weight: 800; color: var(--accent); font-size: 1rem;" id="title-${blockId}">${esc(block.title)}</span>
                    <span style="font-size: 0.76rem; background: #f1f5f9; color: var(--text-muted); padding: 2px 8px; border-radius: 12px; font-weight: 600;" id="meta-${blockId}">Drop X & Y columns</span>
                </div>
                <div style="display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap;">
                    <select id="add-guest-sel-${blockId}" style="padding: 0.3rem 0.6rem; border: 1px solid var(--border); border-radius: 6px; font-size: 0.78rem; background: #f8fafc; font-weight: 600; cursor: pointer;" title="Add another chart into this block for side-by-side comparison">
                        <option value="">+ Compare Chart (Max 4)...</option>
                    </select>
                    <button type="button" class="btn-secondary" draggable="true" id="drag-compare-${blockId}" style="padding: 0.3rem 0.7rem; font-size: 0.78rem; cursor: grab;" title="Drag this button onto another Chart Block (auto-scrolls canvas)!">Drag to Compare</button>
                    <button type="button" class="btn-secondary" id="note-btn-${blockId}" title="Add Observation to Insights Notepad" style="padding: 0.3rem 0.65rem; font-size: 0.78rem;">Add Note</button>
                    <button type="button" class="btn-secondary text-danger" id="del-btn-${blockId}" title="Delete Block" style="padding: 0.3rem 0.65rem; font-size: 0.78rem;">Remove</button>
                </div>
            </div>

            <!-- Shelves Bar -->
            <div class="ws-shelf-bar">
                <div class="ws-shelf-zone" id="shelf-x-${blockId}" data-shelf="x"></div>
                <div class="ws-shelf-zone" id="shelf-y-${blockId}" data-shelf="y"></div>
                <div class="ws-shelf-zone" id="shelf-extra-${blockId}" data-shelf="extra" style="flex: 0.85; min-width: 155px;"></div>

                <div id="kw-box-${blockId}" class="hidden">
                    <input type="text" id="kw-in-${blockId}" value="${esc(block.keyword || "love")}" placeholder="Keyword (e.g. love)..." style="padding: 0.45rem 0.65rem; border: 1px solid var(--border); border-radius: 6px; font-size: 0.82rem; width: 135px;">
                </div>

                <div id="gran-box-${blockId}" class="hidden">
                    <select id="gran-sel-${blockId}" style="padding: 0.45rem 0.6rem; border: 1px solid var(--border); border-radius: 6px; font-size: 0.82rem; background: white; font-weight: 600;">
                        <option value="D">Daily</option>
                        <option value="W">Weekly</option>
                        <option value="M" selected>Monthly</option>
                        <option value="Q">Quarterly</option>
                        <option value="Y">Yearly</option>
                    </select>
                </div>

                <!-- Smart Aggregation Box (Auto-Hidden when not applicable!) -->
                <div id="agg-box-${blockId}" class="hidden">
                    <select id="agg-sel-${blockId}" style="padding: 0.45rem 0.6rem; border: 1px solid var(--border); border-radius: 6px; font-size: 0.82rem; background: white; font-weight: 600;">
                        <option value="sum">Sum</option>
                        <option value="mean">Mean (Avg)</option>
                        <option value="median">Median</option>
                        <option value="min">Min</option>
                        <option value="max">Max</option>
                        <option value="count">Count</option>
                    </select>
                </div>

                <div>
                    <select id="type-sel-${blockId}" style="padding: 0.45rem 0.65rem; border: 1px solid var(--border); border-radius: 6px; font-size: 0.82rem; background: white; font-weight: 700; color: var(--accent);"></select>
                </div>

                <button type="button" class="btn-primary" id="run-btn-${blockId}" style="width: auto; padding: 0.45rem 1.1rem; font-size: 0.84rem;">Plot</button>
            </div>

            <!-- Dynamic House Grid (1, 2, 3 Juggle, or 4 2x2) -->
            <div class="ws-house-grid slots-1" id="house-grid-${blockId}"></div>
        `;

        container.appendChild(blockEl);
        bindBlockEvents(blockId);
        renderBlockShelves(blockId, false);
        renderHouseSlots(blockId);
        refreshAllCompareDropdowns();
        return block;
    }

    function refreshAllCompareDropdowns() {
        const allBlocks = Array.from(state.blocks.values());
        allBlocks.forEach(host => {
            const sel = document.getElementById(`add-guest-sel-${host.id}`);
            if (!sel) return;
            const others = allBlocks.filter(b => b.id !== host.id && !host.guests.includes(b.id));
            sel.innerHTML = `<option value="">+ Compare Chart (${1 + host.guests.length}/4)...</option>` +
                others.map(o => `<option value="${o.id}">${esc(o.title)}</option>`).join("");
        });
    }

    function addGuestToHost(hostId, guestId) {
        const host = state.blocks.get(hostId);
        const guest = state.blocks.get(guestId);
        if (!host || !guest || hostId === guestId) return;
        if (!guest.chartSpec && !guest.tableData) {
            return showToast(`Plot "${guest.title}" first before comparing.`, "error");
        }
        if (host.guests.length >= 3) {
            return showToast("Max 4 charts allowed in one comparison house!", "error");
        }
        if (host.guests.includes(guestId)) {
            return showToast("Chart is already in this comparison house.", "info");
        }
        host.guests.push(guestId);
        markUnsaved();
        renderHouseSlots(hostId);
        refreshAllCompareDropdowns();
        showToast(`Added ${guest.title} to ${host.title}!`, "success");
    }

    function bindBlockEvents(blockId) {
        const block = state.blocks.get(blockId);
        const blockEl = document.getElementById(blockId);

        ["x", "y", "extra"].forEach(shelfType => {
            const zone = document.getElementById(`shelf-${shelfType}-${blockId}`);
            zone.addEventListener("dragover", (e) => {
                e.preventDefault();
                e.stopPropagation();
                handleCanvasDragAutoScroll(e);
                zone.classList.add("drag-over");
            });
            zone.addEventListener("dragleave", () => zone.classList.remove("drag-over"));
            zone.addEventListener("drop", (e) => {
                e.preventDefault();
                e.stopPropagation();
                zone.classList.remove("drag-over");
                const raw = e.dataTransfer.getData("text/plain") || "";
                const col = state.draggedCol || (raw.startsWith("col:") ? raw.slice(4) : "");
                if (col && state.columnsProfile[col]) {
                    assignColumnToBlock(blockId, col, shelfType);
                    state.draggedCol = null;
                }
            });
        });

        document.getElementById(`add-guest-sel-${blockId}`)?.addEventListener("change", (e) => {
            const guestId = e.target.value;
            e.target.value = "";
            if (guestId) addGuestToHost(blockId, guestId);
        });

        const dragCompareBtn = document.getElementById(`drag-compare-${blockId}`);
        dragCompareBtn.addEventListener("dragstart", (e) => {
            if (!block.chartSpec && !block.tableData) {
                e.preventDefault();
                showToast("Plot this chart first before dragging to compare.", "error");
                return;
            }
            state.draggedGuestBlockId = blockId;
            state.draggedCol = null;
            e.dataTransfer.effectAllowed = "copy";
            e.dataTransfer.setData("text/plain", `guest:${blockId}`);
        });
        dragCompareBtn.addEventListener("dragend", () => {
            state.draggedGuestBlockId = null;
            document.querySelectorAll(".ws-host-block").forEach(b => b.classList.remove("drop-allowed", "drop-denied"));
        });

        blockEl.addEventListener("dragover", (e) => {
            handleCanvasDragAutoScroll(e);
            const guestId = state.draggedGuestBlockId;
            if (!guestId || guestId === blockId) return;
            e.preventDefault();
            blockEl.classList.toggle("drop-denied", block.guests.length >= 3);
            blockEl.classList.toggle("drop-allowed", block.guests.length < 3);
        });
        blockEl.addEventListener("dragleave", () => {
            blockEl.classList.remove("drop-allowed", "drop-denied");
        });
        blockEl.addEventListener("drop", (e) => {
            const raw = e.dataTransfer.getData("text/plain") || "";
            const guestId = state.draggedGuestBlockId || (raw.startsWith("guest:") ? raw.slice(6) : "");
            if (!guestId || guestId === blockId) return;
            e.preventDefault();
            blockEl.classList.remove("drop-allowed", "drop-denied");
            state.draggedGuestBlockId = null;
            addGuestToHost(blockId, guestId);
        });

        document.getElementById(`agg-sel-${blockId}`).addEventListener("change", (e) => {
            block.aggFunc = e.target.value;
            executeBlockQuery(blockId);
        });
        document.getElementById(`gran-sel-${blockId}`).addEventListener("change", (e) => {
            block.granularity = e.target.value;
            executeBlockQuery(blockId);
        });
        document.getElementById(`type-sel-${blockId}`).addEventListener("change", (e) => {
            block.chartType = e.target.value;
            executeBlockQuery(blockId);
        });
        document.getElementById(`run-btn-${blockId}`).addEventListener("click", () => executeBlockQuery(blockId));
        document.getElementById(`note-btn-${blockId}`).addEventListener("click", () => Bulb.openForFeature(block.title));

        document.getElementById(`del-btn-${blockId}`).addEventListener("click", () => {
            state.blocks.delete(blockId);
            state.blocks.forEach(b => {
                const idx = b.guests.indexOf(blockId);
                if (idx !== -1) {
                    b.guests.splice(idx, 1);
                    renderHouseSlots(b.id);
                }
            });
            blockEl.remove();
            refreshAllCompareDropdowns();
            markUnsaved();
        });
    }

    function assignColumnToBlock(blockId, col, shelfType) {
        const block = state.blocks.get(blockId);
        if (!block) return;
        const cType = state.columnsProfile[col]?.column_type;

        if (shelfType === "auto") {
            if (block.xCols.length === 0) shelfType = "x";
            else if (!block.yCol && cType === "numeric") shelfType = "y";
            else shelfType = "x";
        }

        if (shelfType === "x") {
            if (!block.xCols.includes(col) && block.xCols.length < 6) block.xCols.push(col);
        } else if (shelfType === "y") {
            block.yCol = col;
        } else if (shelfType === "extra") {
            if (cType === "numeric" && !block.sizeCol) block.sizeCol = col;
            else block.colorCol = col;
        }

        renderBlockShelves(blockId, true);
        executeBlockQuery(blockId);
    }

    function renderBlockShelves(blockId, resetChartTypeToDefault = false) {
        const block = state.blocks.get(blockId);
        const xZone = document.getElementById(`shelf-x-${blockId}`);
        const yZone = document.getElementById(`shelf-y-${blockId}`);
        const extraZone = document.getElementById(`shelf-extra-${blockId}`);
        const validCols = getValidColumns();

        const makeQuickSelect = (placeholder, filterFn) => {
            const opts = validCols.filter(filterFn).map(c => `<option value="${esc(c)}">${esc(c)} (${state.columnsProfile[c]?.column_type})</option>`).join("");
            return `<select class="ws-quick-sel" style="border:none; background:transparent; color:var(--accent); font-size:0.78rem; font-weight:700; cursor:pointer; outline:none; max-width:135px;"><option value="">${placeholder}</option>${opts}</select>`;
        };

        xZone.innerHTML = `<span style="color:var(--text-muted); font-weight:700;">X:</span> ` +
            block.xCols.map((c, idx) => `<span class="ws-chip">${esc(c)} <span class="ws-chip-rm" data-rmx="${idx}">&times;</span></span>`).join(" -> ") +
            (block.xCols.length < 6 ? makeQuickSelect(block.xCols.length ? "+ Add Col" : "+ Add X Col", c => !block.xCols.includes(c)) : "");

        yZone.innerHTML = `<span style="color:var(--text-muted); font-weight:700;">Y:</span> ` +
            (block.yCol
                ? `<span class="ws-chip">${esc(block.yCol)} <span class="ws-chip-rm" data-rmy="1">&times;</span></span>`
                : makeQuickSelect("+ Add Y Metric", () => true));

        const extras = [];
        if (block.colorCol) extras.push(`<span class="ws-chip">Color: ${esc(block.colorCol)} <span class="ws-chip-rm" data-rmc="1">&times;</span></span>`);
        if (block.sizeCol) extras.push(`<span class="ws-chip">Size: ${esc(block.sizeCol)} <span class="ws-chip-rm" data-rms="1">&times;</span></span>`);
        extraZone.innerHTML = `<span style="color:var(--text-muted); font-weight:700;">4D:</span> ` +
            extras.join(" ") +
            ((!block.colorCol || !block.sizeCol) ? makeQuickSelect("+ Color/Size", () => true) : "");

        xZone.querySelector(".ws-quick-sel")?.addEventListener("change", (e) => {
            if (e.target.value) assignColumnToBlock(blockId, e.target.value, "x");
        });
        yZone.querySelector(".ws-quick-sel")?.addEventListener("change", (e) => {
            if (e.target.value) assignColumnToBlock(blockId, e.target.value, "y");
        });
        extraZone.querySelector(".ws-quick-sel")?.addEventListener("change", (e) => {
            if (e.target.value) assignColumnToBlock(blockId, e.target.value, "extra");
        });

        xZone.querySelectorAll("[data-rmx]").forEach(el => {
            el.onclick = () => { block.xCols.splice(Number(el.dataset.rmx), 1); renderBlockShelves(blockId, true); executeBlockQuery(blockId); };
        });
        yZone.querySelector("[data-rmy]")?.addEventListener("click", () => { block.yCol = ""; renderBlockShelves(blockId, true); executeBlockQuery(blockId); });
        extraZone.querySelector("[data-rmc]")?.addEventListener("click", () => { block.colorCol = ""; renderBlockShelves(blockId, true); executeBlockQuery(blockId); });
        extraZone.querySelector("[data-rms]")?.addEventListener("click", () => { block.sizeCol = ""; renderBlockShelves(blockId, true); executeBlockQuery(blockId); });

        const aggSel = document.getElementById(`agg-sel-${blockId}`);
        if (aggSel && block.aggFunc) aggSel.value = block.aggFunc;
        const granSel = document.getElementById(`gran-sel-${blockId}`);
        if (granSel && block.granularity) granSel.value = block.granularity;

        const rule = computeMatrixRule(block);
        document.getElementById(`agg-box-${blockId}`).classList.toggle("hidden", !rule.aggVisible);
        document.getElementById(`gran-box-${blockId}`).classList.toggle("hidden", !rule.granularityVisible);
        document.getElementById(`kw-box-${blockId}`).classList.toggle("hidden", !rule.keywordVisible);

        const metaEl = document.getElementById(`meta-${blockId}`);
        if (metaEl && rule.hint) metaEl.textContent = rule.hint;

        const typeSel = document.getElementById(`type-sel-${blockId}`);
        const prevType = block.chartType;
        typeSel.innerHTML = rule.options.map(o => `<option value="${o.val}">${o.label}</option>`).join("");

        if (!resetChartTypeToDefault && rule.options.some(o => o.val === prevType)) {
            typeSel.value = prevType;
        } else {
            block.chartType = rule.options[0].val;
            typeSel.value = block.chartType;
        }
    }

    // =========================================================================
    // 5. BACKEND EXECUTION & CHART.JS CONFIG BUILDERS
    // =========================================================================
    async function executeBlockQuery(blockId) {
        const block = state.blocks.get(blockId);
        if (!block || block.xCols.length === 0) {
            if (block) { block.chartSpec = null; block.tableData = null; renderHouseSlots(blockId); }
            return;
        }

        const runBtn = document.getElementById(`run-btn-${blockId}`);
        setBtnLoading(runBtn, true, "...");

        try {
            const cType = block.chartType;
            block.tableData = null;
            block.chartSpec = null;

            if (cType === "corr_heatmap") {
                const res = await apiCall("/api/groupby", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ upload_id: state.uploadId, x_cols: block.xCols, y_col: "", chart_type: "heatmap", agg_func: "count" })
                });
                block.tableData = res.chart_data;
                block.title = `Correlation (${block.xCols.length} features)`;
            }
            else if (cType === "scatter" || cType === "bubble" || cType === "line_raw") {
                if (!block.yCol) throw new Error("Select a numeric Y column for Scatter/Bubble.");
                const res = await apiCall("/api/scatter", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        upload_id: state.uploadId,
                        x_col: String(block.xCols[0]),
                        y_col: String(block.yCol),
                        color_col: block.colorCol ? String(block.colorCol) : "",
                        size_col: block.sizeCol ? String(block.sizeCol) : ""
                    })
                });
                block.chartSpec = buildScatterChartConfig(res.points || [], block.xCols[0], block.yCol, cType);
                block.title = `${block.yCol} vs ${block.xCols[0]}` + (block.colorCol ? ` (by ${block.colorCol})` : "");
            }
            else if (cType === "boxplot") {
                const res = await apiCall("/api/workspace/boxplot", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ upload_id: state.uploadId, x_col: String(block.xCols[0]), y_col: String(block.yCol) })
                });
                block.chartSpec = buildBoxplotChartConfig(res.boxplot_data || {}, block.xCols[0], block.yCol);
                block.title = `${block.yCol} Boxplot by ${block.xCols[0]}`;
            }
            else if (cType.startsWith("crosstab_")) {
                const res = await apiCall("/api/workspace/crosstab", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ upload_id: state.uploadId, x_col: String(block.xCols[0]), y_col: String(block.yCol) })
                });
                if (cType === "crosstab_heatmap") {
                    block.tableData = { isCrosstab: true, x_labels: res.x_labels, y_labels: res.y_labels, matrix: res.matrix };
                } else {
                    block.chartSpec = buildCrosstabBarConfig(res, cType === "crosstab_stacked");
                }
                block.title = `${block.xCols[0]} x ${block.yCol} (Count)`;
            }
            else if (cType === "drilldown_bar") {
                const kw = document.getElementById(`kw-in-${blockId}`)?.value.trim() || "love";
                block.keyword = kw;
                const res = await apiCall("/api/drilldown", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ upload_id: state.uploadId, text_col: String(block.xCols[0]), target_col: String(block.yCol), keyword: kw })
                });
                block.chartSpec = buildFlatChartConfig(res.labels || [], res.values || [], "bar", `${block.yCol} matching "${kw}"`);
                block.title = `Keyword "${kw}" in ${block.xCols[0]} by ${block.yCol}`;
            }
            else {
                const dateCols = block.xCols.filter(c => state.columnsProfile[c]?.column_type === "datetime");
                const backendChartType = (cType === "area" || cType === "date_cat_line" || cType === "date_cat_area") ? "line" : cType;
                const useCount = !block.yCol || state.columnsProfile[block.yCol]?.column_type !== "numeric";

                const res = await apiCall("/api/groupby", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        upload_id: state.uploadId,
                        x_cols: block.xCols,
                        y_col: useCount ? "" : String(block.yCol),
                        agg_func: useCount ? "count" : block.aggFunc,
                        chart_type: backendChartType,
                        date_cols: dateCols,
                        date_granularity: block.granularity,
                        sort_order: dateCols.length ? "asc" : "desc"
                    })
                });

                const cd = res.chart_data || {};
                if (cType === "treemap" || cType === "sunburst") {
                    const flat = flattenTreeData(cd.tree_data || []);
                    block.chartSpec = buildFlatChartConfig(
                        flat.map(x => x.name),
                        flat.map(x => x.value),
                        cType === "sunburst" ? "pie" : "bar_horiz",
                        block.yCol || "Value"
                    );
                } else {
                    block.chartSpec = buildFlatChartConfig(cd.labels || [], cd.values || [], cType, useCount ? "Record Count" : `${block.aggFunc.toUpperCase()}(${block.yCol})`);
                }
                block.title = `${useCount ? "Count" : block.aggFunc.toUpperCase() + "(" + block.yCol + ")"} by ${block.xCols.join(" -> ")}`;
            }

            document.getElementById(`title-${blockId}`).textContent = block.title;
            refreshAllCompareDropdowns();
            if (!state.isRestoring) markUnsaved();
            renderHouseSlots(blockId);
            state.blocks.forEach(host => {
                if (host.guests.includes(blockId)) renderHouseSlots(host.id);
            });
        } catch (err) {
            showToast(err.message, "error");
        } finally {
            setBtnLoading(runBtn, false);
        }
    }

    function flattenTreeData(nodes, prefix = "", out = []) {
        nodes.forEach(n => {
            const path = prefix ? `${prefix} -> ${n.name}` : n.name;
            if (Array.isArray(n.children) && n.children.length) {
                flattenTreeData(n.children, path, out);
            } else {
                out.push({ name: path, value: Number(n.value || 0) });
            }
        });
        return out;
    }

    function buildScatterChartConfig(points, xCol, yCol, cType) {
        const groups = {};
        let minS = Infinity, maxS = -Infinity;
        points.forEach(pt => {
            if (pt.size !== undefined && pt.size !== null) {
                const v = Number(pt.size);
                if (!isNaN(v)) {
                    if (v < minS) minS = v;
                    if (v > maxS) maxS = v;
                }
            }
        });
        const spanS = (maxS > minS && isFinite(minS)) ? (maxS - minS) : 1;

        points.forEach(pt => {
            const g = pt.color || "Records";
            if (!groups[g]) groups[g] = [];
            let r = 5;
            if (cType === "bubble" && pt.size !== undefined && pt.size !== null && isFinite(minS)) {
                r = 4 + ((Number(pt.size) - minS) / spanS) * 16;
            }
            groups[g].push({ x: pt.x, y: pt.y, r: Math.round(r * 10) / 10 });
        });

        const datasets = Object.entries(groups).map(([name, data], idx) => ({
            label: name,
            data,
            backgroundColor: PALETTE[idx % PALETTE.length] + "AA",
            borderColor: PALETTE[idx % PALETTE.length],
            showLine: cType === "line_raw"
        }));

        return {
            type: cType === "bubble" ? "bubble" : "scatter",
            data: { datasets },
            options: {
                animation: false, // OPTIMIZED: Disables heavy animation to prevent browser lockup
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { display: datasets.length > 1, position: "bottom" } },
                scales: {
                    x: { title: { display: true, text: xCol } },
                    y: { title: { display: true, text: yCol } }
                }
            }
        };
    }

    function buildBoxplotChartConfig(boxData, xCol, yCol) {
        const cats = Object.keys(boxData);
        const hasPlugin = Boolean(window.Chart?.registry?.controllers?.get("boxplot"));

        if (hasPlugin) {
            return {
                type: "boxplot",
                data: {
                    labels: cats,
                    datasets: [{
                        label: yCol,
                        backgroundColor: "rgba(79, 70, 229, 0.18)",
                        borderColor: "#4f46e5",
                        borderWidth: 2,
                        outlierBackgroundColor: "#ef4444",
                        data: cats.map(c => {
                            const b = boxData[c];
                            return { min: b.min, q1: b.q1, median: b.median, q3: b.q3, max: b.max, outliers: b.outliers || [] };
                        })
                    }]
                },
                options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } }
            };
        }

        return {
            type: "bar",
            data: {
                labels: cats,
                datasets: [
                    { label: "Q1 (25%)", data: cats.map(c => boxData[c].q1), backgroundColor: "#94a3b8" },
                    { label: "Median (50%)", data: cats.map(c => boxData[c].median), backgroundColor: "#4f46e5" },
                    { label: "Q3 (75%)", data: cats.map(c => boxData[c].q3), backgroundColor: "#10b981" }
                ]
            },
            options: { responsive: true, maintainAspectRatio: false }
        };
    }

    function buildCrosstabBarConfig(res, isStacked) {
        const xLabels = res.x_labels || [];
        const yLabels = res.y_labels || [];
        const matrix = res.matrix || [];

        const datasets = yLabels.map((yName, yi) => ({
            label: yName,
            data: xLabels.map((_, xi) => matrix[xi]?.[yi] || 0),
            backgroundColor: PALETTE[yi % PALETTE.length]
        }));

        return {
            type: "bar",
            data: { labels: xLabels, datasets },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { position: "bottom" } },
                scales: { x: { stacked: isStacked }, y: { stacked: isStacked, beginAtZero: true } }
            }
        };
    }

    function renderCrosstabHTMLTable(container, td) {
        const xLabels = td.x_labels || [];
        const yLabels = td.y_labels || [];
        const matrix = td.matrix || [];
        let maxV = 1;
        matrix.forEach(r => r.forEach(v => { if (v > maxV) maxV = v; }));

        let html = `<div style="overflow:auto; height:100%;"><table style="width:100%; border-collapse:collapse; font-size:0.78rem; text-align:center;"><thead><tr><th style="padding:6px; text-align:left; border-bottom:1px solid var(--border);">Category</th>`;
        yLabels.forEach(y => { html += `<th style="padding:6px; border-bottom:1px solid var(--border);">${esc(y)}</th>`; });
        html += `</tr></thead><tbody>`;
        xLabels.forEach((x, xi) => {
            html += `<tr><td style="padding:6px; text-align:left; font-weight:700; border-right:1px solid var(--border);">${esc(x)}</td>`;
            yLabels.forEach((_, yi) => {
                const v = matrix[xi]?.[yi] || 0;
                const alpha = (v / maxV) * 0.75;
                const color = alpha > 0.45 ? "#fff" : "var(--text-main)";
                html += `<td style="padding:6px; background:rgba(79,70,229,${alpha.toFixed(2)}); color:${color}; font-weight:600; border:1px solid rgba(255,255,255,0.4);">${v}</td>`;
            });
            html += `</tr>`;
        });
        html += `</tbody></table></div>`;
        container.innerHTML = html;
    }

    // =========================================================================
    // 6. PHASE B, C & D: GHAR AUR AATMA, JUGGLE MAGIC (3 SLOTS) & EVICTION
    // =========================================================================
    function renderHouseSlots(hostBlockId) {
        const host = state.blocks.get(hostBlockId);
        const gridEl = document.getElementById(`house-grid-${hostBlockId}`);
        if (!host || !gridEl) return;

        Array.from(state.chartInstances.keys()).forEach(k => {
            if (k.startsWith(`wsc-${hostBlockId}-`)) {
                try { state.chartInstances.get(k).destroy(); } catch (e) {}
                state.chartInstances.delete(k);
            }
        });

        if (!host.slotOrder || host.slotOrder.length !== 1 + host.guests.length) {
            host.slotOrder = [hostBlockId, ...host.guests];
        } else {
            const validSet = new Set([hostBlockId, ...host.guests]);
            host.slotOrder = host.slotOrder.filter(id => validSet.has(id));
            validSet.forEach(id => { if (!host.slotOrder.includes(id)) host.slotOrder.push(id); });
        }

        const count = host.slotOrder.length;
        gridEl.className = `ws-house-grid slots-${count}`;
        gridEl.innerHTML = "";

        host.slotOrder.forEach((slotBlockId, slotIdx) => {
            const targetBlock = state.blocks.get(slotBlockId);
            if (!targetBlock) return;
            const isGuest = slotBlockId !== hostBlockId;
            const boxId = `wsbox-${hostBlockId}-${slotIdx}`;
            const canvasId = `wsc-${hostBlockId}-${slotIdx}`;

            const slotCard = document.createElement("div");
            slotCard.className = "ws-slot-card";

            const juggleBtnHtml = (count === 3 && slotIdx > 0)
                ? `<button type="button" class="btn-secondary" data-juggle="${slotIdx}" style="padding:2px 8px; font-size:0.72rem;" title="Promote to Top 100% Width Spotlight">Spotlight Top</button>`
                : "";

            const evictBtnHtml = isGuest
                ? `<button type="button" class="btn-secondary text-danger" data-evict="${slotBlockId}" style="padding:2px 8px; font-size:0.72rem;" title="Release Guest from Comparison">Release</button>`
                : `<span style="font-size:0.72rem; color:var(--accent); background:#eef2ff; padding:2px 8px; border-radius:6px;">Host</span>`;

            slotCard.innerHTML = `
                <div class="ws-slot-header">
                    <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(targetBlock.title)}</span>
                    <div style="display:flex; gap:0.35rem; align-items:center;">
                        ${juggleBtnHtml}
                        ${evictBtnHtml}
                    </div>
                </div>
                <div class="ws-echart-box" id="${boxId}"></div>
            `;
            gridEl.appendChild(slotCard);

            slotCard.querySelector("[data-juggle]")?.addEventListener("click", () => {
                const idx = Number(slotCard.querySelector("[data-juggle]").dataset.juggle);
                const temp = host.slotOrder[0];
                host.slotOrder[0] = host.slotOrder[idx];
                host.slotOrder[idx] = temp;
                renderHouseSlots(hostBlockId);
            });

            slotCard.querySelector("[data-evict]")?.addEventListener("click", () => {
                host.guests = host.guests.filter(g => g !== slotBlockId);
                host.slotOrder = null;
                markUnsaved();
                renderHouseSlots(hostBlockId);
                refreshAllCompareDropdowns();
            });

            const boxEl = document.getElementById(boxId);
            if (targetBlock.tableData) {
                if (targetBlock.tableData.isCrosstab) {
                    renderCrosstabHTMLTable(boxEl, targetBlock.tableData);
                } else {
                    window.ChartRenderer.renderHeatmapTable(boxEl, targetBlock.tableData);
                }
            } else if (targetBlock.chartSpec) {
                boxEl.innerHTML = `<canvas id="${canvasId}"></canvas>`;
                const ctx = document.getElementById(canvasId).getContext("2d");
                const clonedSpec = JSON.parse(JSON.stringify(targetBlock.chartSpec));
                const inst = new Chart(ctx, clonedSpec);
                state.chartInstances.set(canvasId, inst);
            } else {
                boxEl.innerHTML = `<div style="height:100%; display:flex; align-items:center; justify-content:center; color:var(--text-muted); font-size:0.86rem; border:1px dashed var(--border); border-radius:8px;">Select or drag columns into X / Y shelves above to plot</div>`;
            }
        });
    }

    // =========================================================================
    // 7. SAVE / LOAD / DISCARD WORKSPACE LAYOUT (INSTANT SINGLE-API LOAD)
    // =========================================================================
    function markUnsaved() {
        if (state.isRestoring) return;
        state.isSaved = false;
        updateRoomBadges();
    }

    async function saveWorkspaceSession() {
        if (!state.uploadId) return;
        const saveRoomBtn = document.getElementById("btn-ws-save-room");
        const saveLobbyBtn = document.getElementById("btn-ws-save-lobby");
        if (saveRoomBtn) saveRoomBtn.textContent = "Saving...";
        if (saveLobbyBtn) saveLobbyBtn.textContent = "Saving...";

        let layout = Array.from(state.blocks.values()).map(b => ({
            id: b.id, xCols: b.xCols, yCol: b.yCol, colorCol: b.colorCol, sizeCol: b.sizeCol,
            aggFunc: b.aggFunc, granularity: b.granularity, chartType: b.chartType,
            keyword: b.keyword, title: b.title, guests: b.guests, slotOrder: b.slotOrder,
            chartSpec: b.chartSpec, tableData: b.tableData
        }));

        if (JSON.stringify(layout).length > 480 * 1024) {
            layout = layout.map(item => ({ ...item, chartSpec: null, tableData: null }));
        }

        try {
            await apiCall(`/api/uploads/${state.uploadId}/save-workspace`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ layout_json: layout })
            });
            state.isSaved = true;
            updateRoomBadges();
            showToast("Saved", "success");
        } catch (err) {
            showToast(err.message, "error");
            updateRoomBadges();
        }
    }

    function clearWorkspaceMemory() {
        state.chartInstances.forEach(inst => { try { inst.destroy(); } catch (e) {} });
        state.chartInstances.clear();
        state.blocks.clear();
        state.uploadId = null;
        state.columnsProfile = {};
        state.isSaved = false;
        sessionStorage.removeItem(WS_STORAGE_KEY);
        const container = document.getElementById("ws-blocks-container");
        if (container) container.innerHTML = "";
        Bulb.clear();
        syncLobbyState();
    }

    function ensureWsDiscardModal() {
        if (document.getElementById("ws-discard-session-modal")) return;
        const modal = document.createElement("div");
        modal.id = "ws-discard-session-modal";
        modal.className = "hidden system-modal-overlay";
        modal.innerHTML = `
            <div class="system-modal-box">
                <h3>Unsaved Session Alert</h3>
                <p id="ws-discard-modal-msg" style="color: var(--text-muted); font-size: 0.9rem; margin-bottom: 1.5rem;">You have an unsaved Analytics Workspace session. If you discard without saving, your custom chart layout will be cleared (your raw dataset will remain safe in File Manager).</p>
                <div style="display: flex; flex-direction: column; gap: 0.75rem;">
                    <button id="btn-ws-modal-save" class="btn-primary">Save Session</button>
                    <button id="btn-ws-modal-discard" class="btn-secondary text-danger">Discard Session</button>
                    <button id="btn-ws-modal-cancel" class="btn-secondary">Cancel</button>
                </div>
            </div>
        `;
        document.body.appendChild(modal);

        document.getElementById("btn-ws-modal-save")?.addEventListener("click", async () => {
            modal.classList.add("hidden");
            await saveWorkspaceSession();
            exitToWorkspaceLobby();
        });
        document.getElementById("btn-ws-modal-discard")?.addEventListener("click", async () => {
            modal.classList.add("hidden");
            await executeWorkspaceDiscard();
        });
        document.getElementById("btn-ws-modal-cancel")?.addEventListener("click", () => {
            modal.classList.add("hidden");
        });
    }

    async function executeWorkspaceDiscard() {
        if (!state.uploadId) return;
        try {
            await apiCall(`/api/uploads/${state.uploadId}/discard?feature=workspace`, { method: "POST" });
        } catch (e) {}
        clearWorkspaceMemory();
        exitToWorkspaceLobby();
        showToast("Session Discarded", "info");
    }

    function triggerCloseWorkspaceFlow() {
        if (!state.uploadId) return;
        if (state.isSaved) {
            clearWorkspaceMemory();
            exitToWorkspaceLobby();
            return;
        }
        ensureWsDiscardModal();
        document.getElementById("ws-discard-session-modal")?.classList.remove("hidden");
    }

    async function openDataset(uploadId, meta = {}) {
        state.isRestoring = true;

        try {
            const wsRes = await apiCall(`/api/uploads/${uploadId}/workspace`);

            state.uploadId = uploadId;
            state.filename = meta.filename || "dataset.csv";
            state.isCleaned = Boolean(meta.is_cleaned);
            state.columnsProfile = wsRes.columns || {};
            state.blocks.clear();
            state.blockSeq = 0;

            document.getElementById("ws-blocks-container").innerHTML = "";
            renderDataDictionary("");

            const savedLayout = wsRes.layout_json || [];
            if (Array.isArray(savedLayout) && savedLayout.length > 0) {
                const createdBlocks = savedLayout.map(item => createHostBlock(item));
                for (const blk of createdBlocks) {
                    if (blk.xCols.length > 0 && !blk.chartSpec && !blk.tableData) {
                        await executeBlockQuery(blk.id);
                    }
                }
                createdBlocks.forEach(blk => {
                    if (blk.guests && blk.guests.length > 0) renderHouseSlots(blk.id);
                });
                state.isSaved = true;
            } else {
                createHostBlock();
                state.isSaved = false;
            }

            state.isRestoring = false;
            Bulb.init(state.uploadId, markUnsaved);
            enterWorkspaceRoom();
            showToast("Workspace ready", "success");
        } catch (err) {
            state.isRestoring = false;
            showToast(err.message || "Failed to load workspace", "error");
        }
    }

    document.addEventListener("DOMContentLoaded", () => {
        ensureWsDiscardModal();

        // Navigate to File Manager when unlocked, or show toast when locked by Unsaved Session!
        document.getElementById("ws-nav-files-zone")?.addEventListener("click", (e) => {
            if (state.uploadId && Object.keys(state.columnsProfile).length && !state.isSaved) {
                e.stopImmediatePropagation();
                e.preventDefault();
                showToast("Active session in progress close to continue.", "error");
                return;
            }
            if (typeof window.switchAppView === "function") {
                window.switchAppView("fileManager");
            }
        });

        document.getElementById("btn-toggle-datapane")?.addEventListener("click", toggleDataPane);
        document.getElementById("ws-col-search")?.addEventListener("input", (e) => renderDataDictionary(e.target.value));
        document.getElementById("btn-add-ws-block")?.addEventListener("click", () => {
            createHostBlock();
            markUnsaved();
        });

        document.getElementById("btn-ws-resume")?.addEventListener("click", enterWorkspaceRoom);
        document.getElementById("btn-ws-save-lobby")?.addEventListener("click", saveWorkspaceSession);
        document.getElementById("btn-ws-save-room")?.addEventListener("click", saveWorkspaceSession);
        document.getElementById("btn-ws-discard-lobby")?.addEventListener("click", triggerCloseWorkspaceFlow);
        document.getElementById("btn-ws-close-room")?.addEventListener("click", triggerCloseWorkspaceFlow);

        document.getElementById("ws-canvas-area")?.addEventListener("dragover", handleCanvasDragAutoScroll);
        window.addEventListener("resize", resizeAllCharts);
    });

    return {
        openDataset,
        syncLobbyState,
        buildFlatChartConfig,
        saveSession: saveWorkspaceSession,
        discardSession: executeWorkspaceDiscard,
        hasUnsavedSession: () => Boolean(state.uploadId && !state.isSaved),
        getActiveUploadId: () => state.uploadId
    };
})();
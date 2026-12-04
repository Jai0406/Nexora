/**
 * orion.js — Orion Conversational Visual BI Studio (DRY — Reuses AppCore.Charts & WorkspaceEngine)
 */
window.OrionEngine = (function () {
    "use strict";

    const {
        esc, getValidColumns: extractValidCols, fmtNum, showToast, setBtnLoading,
        apiCall, triggerDownload, setSidebarCollapsed, Progress, Bulb, Charts
    } = window.AppCore;

    const state = {
        uploadId: null,
        filename: "dataset.csv",
        isCleaned: false,
        isSaved: false,
        isRestoring: false,
        savedSnapshot: null,
        columnsProfile: {},
        messages: [],
        chartInstances: new Map(),
        msgSeq: 0,
        usedToday: 0,
        dailyQuota: 50
    };

    function getSessionSignature() {
        return JSON.stringify(state.messages.map(m => ({
            id: m.id, query: m.query, config: m.config, viewMode: m.viewMode || "chart"
        })));
    }

    function checkDirtyState() {
        if (state.isRestoring) return;
        state.isSaved = state.savedSnapshot !== null && (getSessionSignature() === state.savedSnapshot);
        updateRoomBadges();
    }

    function syncLobbyState() {
        if (state.isRestoring) return;
        const navZone = document.getElementById("orion-nav-files-zone");
        const activeCard = document.getElementById("orion-active-session-card");
        const fnEl = document.getElementById("orion-session-filename");

        const isUnsaved = Boolean(state.uploadId && Object.keys(state.columnsProfile).length && !state.isSaved);
        if (activeCard) {
            activeCard.classList.toggle("hidden", !isUnsaved);
            if (fnEl) fnEl.textContent = state.filename;
        }
        if (navZone) {
            navZone.style.opacity = isUnsaved ? "0.5" : "1";
            navZone.style.filter = isUnsaved ? "grayscale(1)" : "none";
            navZone.style.cursor = isUnsaved ? "not-allowed" : "pointer";
        }
    }

    function updateRoomBadges() {
        if (state.isRestoring) return;
        const fnEl = document.getElementById("orion-room-filename");
        const badgeEl = document.getElementById("orion-room-badge");
        const cleanEl = document.getElementById("orion-room-cleaned");
        const saveBtn = document.getElementById("btn-orion-save-room");
        const quotaEl = document.getElementById("orion-quota-text");
        const promptInput = document.getElementById("orion-prompt-input");

        if (fnEl) fnEl.textContent = state.filename;
        if (cleanEl) cleanEl.classList.toggle("hidden", !state.isCleaned);
        if (badgeEl) {
            badgeEl.textContent = state.isSaved ? "Saved Session" : "Unsaved Draft";
            badgeEl.style.background = state.isSaved ? "#dcfce3" : "#fef3c7";
            badgeEl.style.color = state.isSaved ? "#15803d" : "#b45309";
        }
        if (saveBtn) {
            saveBtn.style.display = state.isSaved ? "none" : "inline-block";
            saveBtn.textContent = "Save Session";
        }
        if (quotaEl) {
            quotaEl.textContent = `${state.usedToday} / ${state.dailyQuota}`;
            quotaEl.style.color = state.usedToday >= state.dailyQuota ? "var(--danger)" : "var(--accent)";
        }
        if (promptInput) promptInput.placeholder = `Ask Orion a question about ${state.filename}...`;

        syncLobbyState();
    }

    function enterOrionRoom() {
        document.body.classList.add("orion-room-active");
        setSidebarCollapsed(true, false, true);
        document.querySelectorAll(".content-section").forEach(s => s.classList.add("hidden"));
        document.getElementById("orion-room-view")?.classList.remove("hidden");

        const bc = document.getElementById("breadcrumbs");
        if (bc) {
            bc.innerHTML = `
                <span class="breadcrumb-link" id="orion-bc-lobby">Nexora</span>
                <span class="breadcrumb-separator"> / </span>
                <span class="breadcrumb-static">Orion</span>
                <span class="breadcrumb-separator"> / </span>
                <span class="current-page breadcrumb-sub">${esc(state.filename)}</span>
            `;
            document.getElementById("orion-bc-lobby")?.addEventListener("click", exitToOrionLobby);
        }

        Bulb.setVisible(true);
        Bulb.setSection("Orion AI");
        updateRoomBadges();
        setTimeout(resizeAllCharts, 80);
    }

    function exitToOrionLobby() {
        document.body.classList.remove("orion-room-active");
        setSidebarCollapsed(false, false, false);
        document.querySelectorAll(".nav-item").forEach(el => el.classList.remove("active"));
        document.getElementById("nav-orion")?.classList.add("active");
        document.querySelectorAll(".content-section").forEach(s => s.classList.add("hidden"));
        document.getElementById("orion-lobby-view")?.classList.remove("hidden");
        Bulb.setVisible(false);

        const bc = document.getElementById("breadcrumbs");
        if (bc) bc.innerHTML = `<span class="current-page">Orion</span>`;
        syncLobbyState();
    }

    function resizeAllCharts() {
        state.chartInstances.forEach(inst => { try { inst.resize(); } catch (e) {} });
    }

    const getValidColumns = () => extractValidCols(state.columnsProfile);
    function renderColumnDictionary(searchQuery = "") {
        const listEl = document.getElementById("orion-col-list");
        if (!listEl) return;
        listEl.innerHTML = "";
        const q = searchQuery.trim().toLowerCase();

        getValidColumns().filter(c => !q || c.toLowerCase().includes(q)).forEach(col => {
            const cType = state.columnsProfile[col]?.column_type || "categorical";
            const pill = document.createElement("div");
            pill.className = "ws-col-pill";
            pill.style.cursor = "default";
            pill.title = `${col} (${cType})`;
            pill.innerHTML = `
                <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(col)}</span>
                <span class="ws-type-tag ws-type-${esc(cType)}">${esc(cType.replace("free_text", "text"))}</span>
            `;
            listEl.appendChild(pill);
        });
    }

    function syncEmptyStateBanner() {
        document.getElementById("orion-empty-state")?.classList.toggle("hidden", state.messages.length > 0);
    }

    function inferBestChartType(config, labelsCount) {
        const gType = state.columnsProfile[config.group_col]?.column_type;
        if (config.chart_type && ["bar", "line", "pie"].includes(config.chart_type)) {
            return (config.chart_type === "pie" && labelsCount > 8) ? "bar" : config.chart_type;
        }
        if (gType === "datetime") return "line";
        if (labelsCount > 0 && labelsCount <= 6 && config.agg_func === "count") return "pie";
        return "bar";
    }

    function renderMessageCard(msgObj, scrollToBottom = true) {
        syncEmptyStateBanner();
        const feed = document.getElementById("orion-feed");
        if (!feed) return;

        const cardId = msgObj.id;
        document.getElementById(cardId)?.remove();

        const cfg = msgObj.config || {};
        const groupCol = cfg.group_col || "Category";
        const aggFunc = (cfg.agg_func || "count").toUpperCase();
        const aggCol = (cfg.agg_func === "count" || !cfg.agg_col) ? "Records" : cfg.agg_col;
        const chartType = (msgObj.chartType || "bar").toUpperCase();
        const pillText = `GROUP BY ${groupCol}  |  ${aggFunc}(${aggCol})  |  ${chartType} CHART`;
        const metricLabel = cfg.agg_func === "count" ? "Record Count" : `${aggFunc}(${aggCol})`;

        const labels = msgObj.labels || [];
        const values = msgObj.values || [];
        const totalSum = values.reduce((acc, v) => acc + (Number(v) || 0), 0) || 1;
        const isTableMode = msgObj.viewMode === "table";
        const canvasId = `orion-canvas-${cardId}`;

        const tableRowsHtml = labels.map((lbl, idx) => {
            const val = Number(values[idx] || 0);
            return `
                <tr>
                    <td style="color: var(--text-muted); font-weight: 600; width: 60px;">#${idx + 1}</td>
                    <td style="font-weight: 600; color: var(--text-main);">${esc(lbl)}</td>
                    <td style="text-align: right; font-weight: 700; color: var(--accent);">${fmtNum(val)}</td>
                    <td style="text-align: right; color: var(--text-muted);">${((val / totalSum) * 100).toFixed(1)}%</td>
                </tr>
            `;
        }).join("");

        const card = document.createElement("div");
        card.className = "orion-card";
        card.id = cardId;
        card.innerHTML = `
            <div class="orion-card-header">
                <div>
                    <div class="orion-user-question">${esc(msgObj.query)}</div>
                    <div class="orion-query-pill">${esc(pillText)}</div>
                </div>
                <div style="display: flex; align-items: center; gap: 0.45rem; flex-wrap: wrap;">
                    <div class="fm-toggle-group" style="padding: 2px;">
                        <button type="button" class="fm-toggle-btn ${!isTableMode ? "active" : ""}" id="view-chart-${cardId}" style="padding: 0.25rem 0.65rem; font-size: 0.76rem;">Chart View</button>
                        <button type="button" class="fm-toggle-btn ${isTableMode ? "active" : ""}" id="view-table-${cardId}" style="padding: 0.25rem 0.65rem; font-size: 0.76rem;">Table View</button>
                    </div>
                    <button type="button" class="btn-secondary" id="send-ws-${cardId}" style="padding: 0.28rem 0.65rem; font-size: 0.76rem;">Send to Workspace</button>
                    <button type="button" class="btn-secondary" id="note-${cardId}" style="padding: 0.28rem 0.65rem; font-size: 0.76rem;">Add Note</button>
                    <button type="button" class="btn-secondary" id="png-${cardId}" style="padding: 0.28rem 0.65rem; font-size: 0.76rem;">Export PNG</button>
                    <button type="button" class="btn-secondary text-danger" id="rm-${cardId}" style="padding: 0.28rem 0.65rem; font-size: 0.76rem;">Remove</button>
                </div>
            </div>
            <div id="chart-wrap-${cardId}" class="orion-visual-box ${isTableMode ? "hidden" : ""}">
                <canvas id="${canvasId}"></canvas>
            </div>
            <div id="table-wrap-${cardId}" class="orion-table-box ${!isTableMode ? "hidden" : ""}">
                <table class="activity-table">
                    <thead>
                        <tr>
                            <th style="width: 60px;">#</th>
                            <th>${esc(groupCol)}</th>
                            <th style="text-align: right;">${esc(metricLabel)}</th>
                            <th style="text-align: right;">Share (%)</th>
                        </tr>
                    </thead>
                    <tbody>${tableRowsHtml}</tbody>
                </table>
            </div>
        `;
        feed.appendChild(card);

        // DRY Reuse: Use ChartRenderer.buildFlatChartConfig & AppCore.Charts.render
        const chartSpec = window.ChartRenderer.buildFlatChartConfig(labels, values, msgObj.chartType || "bar", metricLabel);
        Charts.render(canvasId, chartSpec, state.chartInstances);

        const btnChart = document.getElementById(`view-chart-${cardId}`);
        const btnTable = document.getElementById(`view-table-${cardId}`);
        const chartWrap = document.getElementById(`chart-wrap-${cardId}`);
        const tableWrap = document.getElementById(`table-wrap-${cardId}`);

        btnChart?.addEventListener("click", () => {
            msgObj.viewMode = "chart";
            btnChart.classList.add("active");
            btnTable.classList.remove("active");
            chartWrap.classList.remove("hidden");
            tableWrap.classList.add("hidden");
            state.chartInstances.get(canvasId)?.resize();
            checkDirtyState();
        });
        btnTable?.addEventListener("click", () => {
            msgObj.viewMode = "table";
            btnTable.classList.add("active");
            btnChart.classList.remove("active");
            tableWrap.classList.remove("hidden");
            chartWrap.classList.add("hidden");
            checkDirtyState();
        });
        document.getElementById(`note-${cardId}`)?.addEventListener("click", () => {
            Bulb.openForFeature(`Orion: ${msgObj.query}`);
            const inp = document.getElementById("bulb-note-input");
            if (inp && labels.length) {
                const topSummary = labels.slice(0, 5)
                    .map((l, i) => `${l}: ${fmtNum(values[i])}`)
                    .join(" | ");
                inp.value = `${msgObj.query}\nTop Breakdown: ${topSummary}`;
            }
        });
        document.getElementById(`png-${cardId}`)?.addEventListener("click", () => {
            const c = document.getElementById(canvasId);
            if (c) triggerDownload(c.toDataURL("image/png"), `Orion_${groupCol}_${aggFunc}.png`);
        });
        document.getElementById(`send-ws-${cardId}`)?.addEventListener("click", () => sendCardToWorkspace(msgObj));
        document.getElementById(`rm-${cardId}`)?.addEventListener("click", () => {
            try { state.chartInstances.get(canvasId)?.destroy(); } catch (e) {}
            state.chartInstances.delete(canvasId);
            state.messages = state.messages.filter(m => m.id !== cardId);
            card.remove();
            syncEmptyStateBanner();
            checkDirtyState();
        });

        if (scrollToBottom) feed.scrollTop = feed.scrollHeight;
    }

    async function sendCardToWorkspace(msgObj) {
        if (!state.uploadId) return;
        try {
            const wsRes = await apiCall(`/api/uploads/${state.uploadId}/workspace`);
            const existingLayout = Array.isArray(wsRes.layout_json) ? wsRes.layout_json : [];
            const cfg = msgObj.config || {};
            const useCount = cfg.agg_func === "count" || !cfg.agg_col || cfg.agg_col === cfg.group_col;

            existingLayout.push({
                id: `ws-host-orion-${Date.now()}`,
                xCols: [cfg.group_col],
                yCol: useCount ? "" : cfg.agg_col,
                colorCol: "", sizeCol: "",
                aggFunc: cfg.agg_func || "count",
                granularity: "M",
                chartType: msgObj.chartType || "bar",
                keyword: "",
                title: msgObj.query,
                guests: [], slotOrder: null, chartSpec: null, tableData: null
            });

            await apiCall(`/api/uploads/${state.uploadId}/save-workspace`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ layout_json: existingLayout })
            });
            showToast("Chart sent to Analytics Workspace!", "success");
        } catch (err) {
            showToast(err.message || "Could not send to Workspace", "error");
        }
    }

    async function handleAskOrion(rawQueryText) {
        const query = (rawQueryText || "").trim();
        if (!query || !state.uploadId) return;

        const inputEl = document.getElementById("orion-prompt-input");
        const askBtn = document.getElementById("btn-orion-ask");
        if (inputEl) inputEl.value = "";
        setBtnLoading(askBtn, true, "Analyzing...");

        try {
            const nlRes = await apiCall("/api/ai/nl-query", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ upload_id: state.uploadId, query })
            });

            state.usedToday = Math.min(state.dailyQuota, state.usedToday + 1);
            const cfg = nlRes.config || {};
            const groupCol = cfg.group_col;
            if (!groupCol || !state.columnsProfile[groupCol]) {
                throw new Error("Orion could not match a valid column. Try clicking a column from the left dictionary.");
            }

            const gType = state.columnsProfile[groupCol]?.column_type;
            const rawAggCol = cfg.agg_col;
            const aggColType = rawAggCol ? state.columnsProfile[rawAggCol]?.column_type : null;
            const useCount = cfg.agg_func === "count" || !rawAggCol || rawAggCol === groupCol || aggColType !== "numeric";
            const finalAggFunc = useCount ? "count" : (cfg.agg_func || "mean");
            const finalYCol = useCount ? "" : rawAggCol;

            const grpRes = await apiCall("/api/groupby", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    upload_id: state.uploadId,
                    x_cols: [groupCol],
                    y_col: finalYCol,
                    agg_func: finalAggFunc,
                    chart_type: "bar",
                    date_cols: gType === "datetime" ? [groupCol] : [],
                    date_granularity: "M",
                    sort_order: gType === "datetime" ? "asc" : (cfg.sort_order || "desc")
                })
            });

            const cd = grpRes.chart_data || {};
            const labels = cd.labels || [];
            const values = cd.values || [];

            state.msgSeq++;
            const msgObj = {
                id: `orion-msg-${Date.now()}-${state.msgSeq}`,
                query,
                config: { group_col: groupCol, agg_col: finalYCol, agg_func: finalAggFunc, sort_order: cfg.sort_order || "desc" },
                chartType: inferBestChartType(cfg, labels.length),
                viewMode: "chart",
                labels,
                values
            };
            state.messages.push(msgObj);
            renderMessageCard(msgObj, true);
            
            // Auto-purge memory safety (Keep max 50 charts in DOM)
            if (state.messages.length > 50) {
                const oldMsg = state.messages.shift();
                const oldCanvasId = `orion-canvas-${oldMsg.id}`;
                try { state.chartInstances.get(oldCanvasId)?.destroy(); } catch (e) {}
                state.chartInstances.delete(oldCanvasId);
                document.getElementById(oldMsg.id)?.remove();
            }
            checkDirtyState();
        } catch (err) {
            showToast(err.message || "Orion could not process that query.", "error");
            updateRoomBadges();
        } finally {
            setBtnLoading(askBtn, false);
            inputEl?.focus();
        }
    }

    async function saveOrionSession() {
        if (!state.uploadId) return;
        const saveRoomBtn = document.getElementById("btn-orion-save-room");
        const saveLobbyBtn = document.getElementById("btn-orion-save-lobby");
        if (saveRoomBtn) saveRoomBtn.textContent = "Saving...";
        if (saveLobbyBtn) saveLobbyBtn.textContent = "Saving...";

        try {
            await apiCall(`/api/uploads/${state.uploadId}/save-orion`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ messages_json: state.messages })
            });
            state.savedSnapshot = getSessionSignature();
            state.isSaved = true;
            updateRoomBadges();
            showToast("Saved", "success");
        } catch (err) {
            showToast(err.message || "Failed to save Orion session", "error");
            updateRoomBadges();
        }
    }

    function clearOrionMemory() {
        Charts.destroyAll(state.chartInstances);
        state.messages = [];
        state.uploadId = null;
        state.columnsProfile = {};
        state.isSaved = false;
        state.savedSnapshot = null;
        document.getElementById("orion-feed")?.querySelectorAll(".orion-card").forEach(c => c.remove());
        syncEmptyStateBanner();
        Bulb.clear();
        syncLobbyState();
    }

    function ensureOrionDiscardModal() {
        if (document.getElementById("orion-discard-session-modal")) return;
        const modal = document.createElement("div");
        modal.id = "orion-discard-session-modal";
        modal.className = "hidden system-modal-overlay";
        modal.innerHTML = `
            <div class="system-modal-box">
                <h3>Unsaved Session Alert</h3>
                <p style="color: var(--text-muted); font-size: 0.9rem; margin-bottom: 1.5rem;">You have an unsaved Orion session. If you discard without saving, your conversational charts will be cleared (your raw dataset and profile remain safe in File Manager).</p>
                <div style="display: flex; flex-direction: column; gap: 0.75rem;">
                    <button id="btn-orion-modal-save" class="btn-primary">Save Session</button>
                    <button id="btn-orion-modal-discard" class="btn-secondary text-danger">Discard Session</button>
                    <button id="btn-orion-modal-cancel" class="btn-secondary">Cancel</button>
                </div>
            </div>
        `;
        document.body.appendChild(modal);

        document.getElementById("btn-orion-modal-save")?.addEventListener("click", async () => {
            modal.classList.add("hidden");
            await saveOrionSession();
            exitToOrionLobby();
        });
        document.getElementById("btn-orion-modal-discard")?.addEventListener("click", async () => {
            modal.classList.add("hidden");
            if (state.uploadId) {
                try { await apiCall(`/api/uploads/${state.uploadId}/discard?feature=orion`, { method: "POST" }); } catch (e) {}
            }
            clearOrionMemory();
            exitToOrionLobby();
            showToast("Session Discarded", "info");
        });
        document.getElementById("btn-orion-modal-cancel")?.addEventListener("click", () => modal.classList.add("hidden"));
    }

    function triggerCloseOrionFlow() {
        if (!state.uploadId) return;
        if (state.isSaved) {
            clearOrionMemory();
            exitToOrionLobby();
            return;
        }
        ensureOrionDiscardModal();
        document.getElementById("orion-discard-session-modal")?.classList.remove("hidden");
    }

    async function openDataset(uploadId, meta = {}) {
        state.isRestoring = true;
        const ramHit = window.AppCore.RamCache?.[uploadId];
        const hasRamCols = Boolean(ramHit && ramHit.columns && Object.keys(ramHit.columns).length);

        try {
            const initRes = await apiCall(`/api/uploads/${uploadId}/orion-init?skip_schema=${hasRamCols ? "true" : "false"}`);

            Charts.destroyAll(state.chartInstances);
            state.uploadId = uploadId;
            state.filename = meta.filename || "dataset.csv";
            state.isCleaned = Boolean(meta.is_cleaned);
            state.columnsProfile = hasRamCols ? ramHit.columns : (initRes.columns || {});
            state.usedToday = initRes.used_today ?? 0;
            state.dailyQuota = initRes.daily_quota ?? 50;
            state.messages = Array.isArray(initRes.messages) ? initRes.messages : [];
            state.msgSeq = state.messages.length;

            document.getElementById("orion-feed")?.querySelectorAll(".orion-card").forEach(c => c.remove());
            renderColumnDictionary("");

            if (state.messages.length > 0) {
                state.messages.forEach(m => renderMessageCard(m, false));
                state.savedSnapshot = getSessionSignature();
                state.isSaved = true;
            } else {
                syncEmptyStateBanner();
                state.savedSnapshot = null;
                state.isSaved = false;
            }

            state.isRestoring = false;
            Bulb.init(state.uploadId, () => { state.isSaved = false; updateRoomBadges(); });
            enterOrionRoom();
            showToast("Orion Studio Ready", "success");
        } catch (err) {
            state.isRestoring = false;
            Progress.hide();
            showToast(err.message || "Failed to initialize Orion Studio", "error");
        }
    }

    document.addEventListener("DOMContentLoaded", () => {
        ensureOrionDiscardModal();

        document.getElementById("orion-nav-files-zone")?.addEventListener("click", (e) => {
            if (state.uploadId && Object.keys(state.columnsProfile).length && !state.isSaved) {
                e.stopImmediatePropagation();
                e.preventDefault();
                showToast("Active session in progress close to continue.", "error");
                return;
            }
            window.switchAppView?.("fileManager");
        });

        document.getElementById("btn-toggle-orionpane")?.addEventListener("click", () => {
            document.getElementById("orion-context-pane")?.classList.toggle("pane-collapsed");
            setTimeout(resizeAllCharts, 300);
        });
        document.getElementById("orion-col-search")?.addEventListener("input", (e) => renderColumnDictionary(e.target.value));

        document.getElementById("orion-prompt-form")?.addEventListener("submit", (e) => {
            e.preventDefault();
            const input = document.getElementById("orion-prompt-input");
            if (input?.value.trim()) handleAskOrion(input.value);
        });

        document.getElementById("btn-orion-resume")?.addEventListener("click", enterOrionRoom);
        document.getElementById("btn-orion-save-lobby")?.addEventListener("click", saveOrionSession);
        document.getElementById("btn-orion-save-room")?.addEventListener("click", saveOrionSession);
        document.getElementById("btn-orion-discard-lobby")?.addEventListener("click", triggerCloseOrionFlow);
        document.getElementById("btn-orion-close-room")?.addEventListener("click", triggerCloseOrionFlow);
        
        document.getElementById("btn-orion-add-advice-note")?.addEventListener("click", () => {
            const summaryText = document.getElementById("orion-prompt-input")?.value || "";
            if (summaryText) {
                Bulb.openForFeature("Orion Conversational Insight");
                const inp = document.getElementById("bulb-note-input");
                if (inp) inp.value = summaryText;
            } else {
                showToast("Please type something to add as an insight.", "info");
            }
        });

        window.addEventListener("resize", resizeAllCharts);
    });

    return {
        openDataset,
        syncLobbyState,
        saveSession: saveOrionSession,
        discardSession: async () => {
            if (state.uploadId) {
                try { await apiCall(`/api/uploads/${state.uploadId}/discard?feature=orion`, { method: "POST" }); } catch (e) {}
            }
            clearOrionMemory();
        },
        hasUnsavedSession: () => Boolean(state.uploadId && !state.isSaved),
        getActiveUploadId: () => state.uploadId
    };
})();
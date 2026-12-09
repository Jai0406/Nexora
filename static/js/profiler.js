/**
 * profiler.js — Data Profiler UI, KPIs, Tab Batching, Modals, Compare & Session Manager
 */
(function () {
    "use strict";

    const { esc, isUnnamedCol, showToast: notify, apiCall: engineApi, Charts, Progress, Bulb, setSidebarCollapsed, triggerDownload } = window.AppCore;
    const ChartRenderer = window.ChartRenderer;

    const STORAGE_KEY = "autoprofile_active_profiler_session";
    const TAB_CATEGORY_LABELS = {
        "tab-overview": "Data Profiler",
        "tab-numeric": "Data Profiler • Metrics & Distributions",
        "tab-category": "Data Profiler • Segments & Groups",
        "tab-time": "Data Profiler • Timeline Trends",
        "tab-text": "Data Profiler • Text Analysis & Sentiment"
    };

    const state = {
        uploadId: null,
        filename: "dataset.csv",
        profileData: null,
        isSaved: false,
        isCleaned: false,
        activeTab: "tab-overview",
        activeCharts: new Map(),
        compareCharts: new Map(),
        keyFindingCols: new Set(),
        tabQueues: { "tab-numeric": [], "tab-category": [], "tab-time": [], "tab-text": [] },
        tabLoadedCount: { "tab-numeric": 0, "tab-category": 0, "tab-time": 0, "tab-text": 0 },
        sentimentCols: new Set(),
        selectedCompareCols: new Set(),
        explorerFilterType: "all",
        explorerSearchQuery: "",
        inspectorData: [],
        inspectorPage: 1,
        catSheetItems: [],
        catSheetColumn: "",
        heatmapIncludeBool: false,
        customHeatmapData: null
    };

    function safeKey(col) {
        const keys = Object.keys(state.profileData?.columns || {});
        return keys.indexOf(col) + "_" + String(col).replace(/[^a-zA-Z0-9]/g, "_");
    }

    const destroyActiveTabCharts = () => Charts.destroyAll(state.activeCharts);
    const destroyCompareCharts = () => Charts.destroyAll(state.compareCharts);
    const mountChartInWrapper = (wrapperId, canvasId, config, isCompare = false) =>
        Charts.mountInWrapper(wrapperId, canvasId, config, isCompare ? state.compareCharts : state.activeCharts);

    function saveStateToSessionStorage() {
        if (!state.uploadId) {
            sessionStorage.removeItem(STORAGE_KEY);
            return;
        }
        try {
            sessionStorage.setItem(STORAGE_KEY, JSON.stringify({
                uploadId: state.uploadId,
                filename: state.filename,
                isSaved: state.isSaved,
                isCleaned: state.isCleaned
            }));
        } catch (e) {}
    }

    // =========================================================================
    // 1. AUXILIARY MODALS (Duplicates Inspector, Category/Bin Sheet, Compare, Heatmap)
    // =========================================================================
    function ensureAuxiliaryModals() {
        if (document.getElementById("profiler-aux-modals")) return;
        const wrapper = document.createElement("div");
        wrapper.id = "profiler-aux-modals";
        wrapper.innerHTML = `
            <div id="duplicates-modal" class="hidden system-modal-overlay" style="z-index: 9100;">
                <div style="background: var(--surface); border-radius: 12px; width: 92vw; max-width: 1150px; max-height: 85vh; display: flex; flex-direction: column; padding: 1.5rem 2rem; box-shadow: 0 20px 40px rgba(0,0,0,0.2);">
                    <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid var(--border); padding-bottom: 1rem; margin-bottom: 1rem;">
                        <div>
                            <h3 id="dup-modal-title" style="margin: 0; font-size: 1.2rem;">Duplicate Rows Inspector</h3>
                            <p id="dup-modal-subtitle" style="margin: 0.2rem 0 0; font-size: 0.85rem; color: var(--text-muted);">Showing sample records</p>
                        </div>
                        <button id="btn-close-dup-modal" class="btn-icon" style="font-size: 1.5rem;">&times;</button>
                    </div>
                    <div class="table-responsive" style="flex: 1; max-height: 60vh;">
                        <table class="activity-table" id="dup-modal-table">
                            <thead id="dup-modal-thead"></thead>
                            <tbody id="dup-modal-tbody"></tbody>
                        </table>
                    </div>
                    <div style="display: flex; justify-content: space-between; align-items: center; padding-top: 1rem; border-top: 1px solid var(--border); margin-top: 1rem;">
                        <span id="dup-page-info" style="font-size: 0.88rem; color: var(--text-muted);">Page 1</span>
                        <div style="display: flex; gap: 0.5rem;">
                            <button id="btn-dup-prev" class="btn-secondary" style="padding: 0.4rem 0.9rem; font-size: 0.85rem;">&larr; Prev</button>
                            <button id="btn-dup-next" class="btn-secondary" style="padding: 0.4rem 0.9rem; font-size: 0.85rem;">Next &rarr;</button>
                        </div>
                    </div>
                </div>
            </div>

            <div id="category-sheet-modal" class="hidden system-modal-overlay" style="z-index: 9200;">
                <div style="background: var(--surface); border-radius: 12px; width: 90vw; max-width: 720px; max-height: 85vh; display: flex; flex-direction: column; padding: 1.5rem 2rem; box-shadow: 0 20px 40px rgba(0,0,0,0.22);">
                    <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid var(--border); padding-bottom: 0.85rem; margin-bottom: 1rem;">
                        <div>
                            <h3 id="cat-sheet-title" style="margin: 0; font-size: 1.2rem; color: var(--text-main);">Category Breakdown</h3>
                            <p id="cat-sheet-subtitle" style="margin: 0.2rem 0 0; font-size: 0.84rem; color: var(--text-muted);">Complete value counts & share distribution</p>
                        </div>
                        <button id="btn-close-cat-sheet" class="btn-icon" style="font-size: 1.5rem;">&times;</button>
                    </div>
                    <div style="margin-bottom: 0.85rem;">
                        <input type="text" id="cat-sheet-search" placeholder="Search category value..." style="width: 100%; padding: 0.6rem 0.9rem; border: 1px solid var(--border); border-radius: 8px; font-size: 0.9rem;">
                    </div>
                    <div class="table-responsive" style="flex: 1; max-height: 58vh; min-height: 240px;">
                        <table class="activity-table">
                            <thead>
                                <tr>
                                    <th style="width: 70px;">#</th>
                                    <th>Category Value</th>
                                    <th style="text-align: right;">Count</th>
                                    <th style="text-align: right;">Share (%)</th>
                                </tr>
                            </thead>
                            <tbody id="cat-sheet-tbody"></tbody>
                        </table>
                    </div>
                </div>
            </div>

            <div id="compare-popup-modal" class="hidden system-modal-overlay" style="z-index: 9000;">
                <div style="background: var(--bg); border-radius: 14px; width: 95vw; max-width: 1400px; height: 90vh; display: flex; flex-direction: column; overflow: hidden; box-shadow: 0 25px 50px rgba(0,0,0,0.25);">
                    <div style="background: var(--surface); padding: 1rem 1.75rem; border-bottom: 1px solid var(--border); display: flex; justify-content: space-between; align-items: center;">
                        <div>
                            <h3 id="compare-popup-title" style="margin: 0; font-size: 1.15rem;">Feature Inspector</h3>
                            <p style="margin: 0; font-size: 0.82rem; color: var(--text-muted);">Tip: Use the 💡 Insights in the bottom-right corner to write down notes!</p>
                        </div>
                        <button id="btn-close-compare-popup" class="btn-secondary text-danger" style="padding: 0.4rem 0.9rem;">✖ Close</button>
                    </div>
                    <div id="compare-popup-grid" style="flex: 1; padding: 1.5rem; overflow-y: auto; display: grid; gap: 1.25rem;"></div>
                </div>
            </div>

            <div id="heatmap-custom-modal" class="hidden system-modal-overlay" style="z-index: 9100;">
                <div class="system-modal-box" style="max-width: 540px; text-align: left;">
                    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.75rem;">
                        <h3 style="margin: 0;">Customize Correlation Columns</h3>
                        <button id="btn-close-heatmap-modal" class="btn-icon" style="font-size: 1.4rem;">&times;</button>
                    </div>
                    <p style="font-size: 0.85rem; color: var(--text-muted); margin-bottom: 1rem;">Select between 2 and 20 numeric/boolean columns to compute a custom correlation matrix.</p>
                    <div id="heatmap-cols-list" style="max-height: 260px; overflow-y: auto; border: 1px solid var(--border); border-radius: 8px; padding: 0.75rem; display: grid; grid-template-columns: 1fr 1fr; gap: 0.5rem; margin-bottom: 1.25rem;"></div>
                    <div style="display: flex; justify-content: flex-end; gap: 0.75rem;">
                        <button id="btn-reset-heatmap" class="btn-secondary" style="padding: 0.5rem 1rem;">Reset to Top 15</button>
                        <button id="btn-apply-heatmap" class="btn-primary" style="width: auto; padding: 0.5rem 1.25rem;">Generate Matrix</button>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(wrapper);
    }

    // =========================================================================
    // 2. NAVIGATION, VISIBILITY & SESSION LOCKS
    // =========================================================================
    function syncUploadZoneLock() {
        const dropZone = document.getElementById("drop-zone");
        const activeCard = document.getElementById("active-session-card");
        const activeFilename = document.getElementById("active-session-filename");
        const activeStatus = document.getElementById("active-session-status");

        const hasActiveSession = Boolean(state.uploadId && state.profileData);
        const isUnsaved = hasActiveSession && !state.isSaved;

        if (activeCard) {
            activeCard.classList.toggle("hidden", !isUnsaved);
            if (activeFilename) activeFilename.textContent = state.filename;
            if (activeStatus) {
                activeStatus.textContent = "Unsaved Draft";
                activeStatus.style.background = "#fef3c7";
                activeStatus.style.color = "#b45309";
            }
        }

        if (dropZone) {
            dropZone.style.opacity = isUnsaved ? "0.5" : "1";
            dropZone.style.filter = isUnsaved ? "grayscale(1)" : "none";
            dropZone.style.cursor = isUnsaved ? "not-allowed" : "pointer";
        }
    }

    function updateHeaderBadges() {
        const fnEl = document.getElementById("report-filename");
        const badgeEl = document.getElementById("report-badge");
        const cleanEl = document.getElementById("report-cleaned-badge");
        const saveBtn = document.getElementById("btn-header-save");
        const saveMainBtn = document.getElementById("btn-save-session-main");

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
        if (saveMainBtn) {
            saveMainBtn.classList.toggle("hidden", state.isSaved);
            saveMainBtn.textContent = "Save Session";
        }
        syncUploadZoneLock();
        saveStateToSessionStorage();
    }

    function setReportBreadcrumbs() {
        const bc = document.getElementById("breadcrumbs");
        if (!bc) return;
        bc.innerHTML = `
            <span class="breadcrumb-link" id="bc-home-link">Nexora</span>
            <span class="breadcrumb-separator"> / </span>
            <span class="current-page breadcrumb-sub">Data Profiler</span>
            <span class="breadcrumb-separator"> / </span>
            <span class="current-page breadcrumb-sub">${esc(state.filename)}</span>
        `;
        document.getElementById("bc-home-link")?.addEventListener("click", showUploadWorkspaceScreen);
    }

    function showUploadWorkspaceScreen() {
        setSidebarCollapsed(false, false, false);
        document.getElementById("profiler-report-view")?.classList.add("hidden");
        document.getElementById("workspace-view")?.classList.remove("hidden");
        Bulb.setVisible(false);
        const bc = document.getElementById("breadcrumbs");
        if (bc) bc.innerHTML = `<span class="current-page">Data Profiler</span>`;
        syncUploadZoneLock();
    }

    function showReportCanvasScreen() {
        setSidebarCollapsed(true, false, true);
        document.querySelectorAll(".content-section").forEach(s => s.classList.add("hidden"));
        document.getElementById("profiler-report-view")?.classList.remove("hidden");
        Bulb.setVisible(true);
        setReportBreadcrumbs();
        updateHeaderBadges();
    }

    function syncWorkspaceState() {
        syncUploadZoneLock();
    }

    // =========================================================================
    // 3. SAVE & DISCARD SESSION HANDLERS
    // =========================================================================
    async function saveCurrentSession() {
        if (!state.uploadId || !state.profileData) return;
        const saveBtn = document.getElementById("btn-header-save");
        const saveMainBtn = document.getElementById("btn-save-session-main");
        if (saveBtn) saveBtn.textContent = "Saving...";
        if (saveMainBtn) saveMainBtn.textContent = "Saving...";

        try {
            const payloadToCache = {
                upload_id: state.uploadId,
                filename: state.filename,
                sentiment_columns: Array.from(state.sentimentCols),
                ...state.profileData
            };
            await engineApi(`/api/uploads/${state.uploadId}/save-session`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ profile_json: payloadToCache })
            });
            state.isSaved = true;
            updateHeaderBadges();
            notify("Saved", "success");
        } catch (err) {
            notify("Error Saving", "error");
            updateHeaderBadges();
        }
    }

    async function discardCurrentSession() {
        if (!state.uploadId) return;
        try {
            await engineApi(`/api/uploads/${state.uploadId}/discard`, { method: "POST" });
        } catch (e) {}
        clearSessionMemory();
        notify("Session Discarded", "info");
        showUploadWorkspaceScreen();
    }

    function clearSessionMemory() {
        destroyActiveTabCharts();
        destroyCompareCharts();
        state.uploadId = null;
        state.profileData = null;
        state.isSaved = false;
        state.selectedCompareCols.clear();
        sessionStorage.removeItem(STORAGE_KEY);
        Bulb.clear();
        syncUploadZoneLock();
    }

    function triggerCloseSessionFlow() {
        if (!state.uploadId) return;
        if (state.isSaved) {
            clearSessionMemory();
            showUploadWorkspaceScreen();
            return;
        }
        const modal = document.getElementById("discard-session-modal");
        const msg = document.getElementById("discard-modal-msg");
        if (msg) {
            const count = Bulb.getCount();
            msg.textContent = count > 0
                ? `You have an unsaved Data Profiler session with ${count} insight(s). If you discard without saving, your report cache and insights will be permanently deleted (your raw dataset will remain safe in File Manager).`
                : `You have an unsaved Data Profiler session. If you discard without saving, your computed report cache will be cleared (your raw dataset will remain safe in File Manager).`;
        }
        modal?.classList.remove("hidden");
    }

    // =========================================================================
    // 4. KPI RIBBON & KEY FINDINGS SLIDER
    // =========================================================================
    function renderKPIsAndKeyFindings() {
        const stats = state.profileData.stats || {};
        const cols = state.profileData.columns || {};

        const totalRows = stats.total_rows || 0;
        const completeRows = stats.complete_rows ?? totalRows;
        const validColKeys = Object.keys(cols).filter(c => !isUnnamedCol(c));
        const totalCols = validColKeys.length || stats.total_columns || 0;

        document.getElementById("kpi-rows").textContent = totalRows.toLocaleString();
        document.getElementById("kpi-rows-sub").textContent = `${stats.complete_rows_pct ?? 100}% Complete Rows (${completeRows.toLocaleString()})`;

        document.getElementById("kpi-cols").textContent = totalCols;
        const memKb = stats.memory_usage_kb || 0;
        document.getElementById("kpi-cols-sub").textContent = memKb > 1024 ? `${(memKb / 1024).toFixed(2)} MB Memory` : `${memKb} KB Memory`;

        const totalNullCells = stats.total_missing || 0;
        const nullPct = stats.missing_pct || 0;
        const affectedCols = stats.missing_cols_count ?? validColKeys.filter(c => (cols[c].null_count || 0) > 0).length;
        const emptyRows = stats.empty_rows_count ?? 0;

        document.getElementById("kpi-missing").textContent = `${totalNullCells.toLocaleString()} (${nullPct}%)`;
        document.getElementById("kpi-missing-sub").textContent = `${affectedCols} of ${totalCols} cols affected • ${emptyRows} empty rows`;

        const dupCount = stats.duplicate_rows || 0;
        document.getElementById("kpi-duplicates").textContent = dupCount.toLocaleString();

        const dupCard = document.getElementById("kpi-duplicates-card");
        if (dupCard) {
            const dupSub = dupCard.querySelector(".stat-sub");
            if (dupCount === 0) {
                dupCard.classList.remove("kpi-interactive-card");
                dupCard.style.cursor = "default";
                dupCard.style.pointerEvents = "none";
                dupCard.title = "No duplicate rows detected";
                if (dupSub) dupSub.textContent = "100% Unique rows";
            } else {
                dupCard.classList.add("kpi-interactive-card");
                dupCard.style.cursor = "pointer";
                dupCard.style.pointerEvents = "auto";
                dupCard.title = "Click to inspect duplicate rows";
                if (dupSub) dupSub.textContent = "Click to inspect sample";
            }
        }

        const constantCols = validColKeys.filter(c => cols[c].is_constant);
        const constNotice = document.getElementById("constant-cols-notice");
        if (constNotice) {
            if (constantCols.length > 0) {
                constNotice.textContent = `ℹ️ ${constantCols.length} Constant column(s) excluded: ${constantCols.slice(0, 5).join(", ")}${constantCols.length > 5 ? "..." : ""}`;
                constNotice.classList.remove("hidden");
            } else {
                constNotice.classList.add("hidden");
            }
        }

        state.keyFindingCols.clear();
        const anomalyCols = validColKeys
            .filter(c => !cols[c].is_constant && cols[c].finding_badge)
            .sort((a, b) => (cols[b].priority_score || 0) - (cols[a].priority_score || 0));

        anomalyCols.slice(0, 6).forEach(c => state.keyFindingCols.add(c));

        const kfContainer = document.getElementById("key-findings-container");
        const kfSection = document.getElementById("key-findings-section");
        if (!kfContainer || !kfSection) return;
        kfContainer.innerHTML = "";

        if (anomalyCols.length === 0 && constantCols.length === 0) {
            kfSection.classList.add("hidden");
            return;
        }
        kfSection.classList.remove("hidden");

        if (anomalyCols.length === 0) {
            kfContainer.innerHTML = `<div style="color: var(--text-muted); font-size: 0.9rem; padding: 0.5rem 0;">✅ No severe column anomalies (high nulls, extreme skew, or heavy outliers) detected.</div>`;
            return;
        }

        anomalyCols.forEach(col => {
            const info = cols[col];
            const card = document.createElement("div");
            card.className = "kf-card";
            card.title = "Click to inspect this feature";
            card.innerHTML = `
                <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 0.5rem;">
                    <strong style="font-size: 0.95rem; color: var(--text-main); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${esc(col)}">${esc(col)}</strong>
                    <span class="finding-badge" style="white-space: nowrap; margin-top: 0;">${info.finding_badge}</span>
                </div>
                <div class="kf-meta-pills">
                    <span class="kf-pill">Type: <b>${info.column_type}</b></span>
                    <span class="kf-pill">Unique: <b>${info.nunique}</b></span>
                    <span class="kf-pill">Nulls: <b>${info.null_pct}%</b></span>
                </div>
            `;
            card.onclick = () => {
                state.selectedCompareCols.clear();
                state.selectedCompareCols.add(col);
                openComparePopup();
            };
            kfContainer.appendChild(card);
        });
    }

    // =========================================================================
    // 5. DYNAMIC TABS, BATCHING & CHART CARD WIRING (Using ChartRenderer)
    // =========================================================================
    function prepareTabQueues() {
        const cols = state.profileData.columns || {};
        state.tabQueues = { "tab-numeric": [], "tab-category": [], "tab-time": [], "tab-text": [] };
        state.tabLoadedCount = { "tab-numeric": 0, "tab-category": 0, "tab-time": 0, "tab-text": 0 };

        const sortedCols = Object.keys(cols)
            .filter(c => !cols[c].is_constant && !isUnnamedCol(c))
            .sort((a, b) => (cols[b].priority_score || 0) - (cols[a].priority_score || 0));

        const rawBuckets = { "tab-numeric": [], "tab-category": [], "tab-time": [], "tab-text": [] };
        sortedCols.forEach(c => {
            const t = cols[c].column_type;
            if (t === "numeric") rawBuckets["tab-numeric"].push(c);
            else if (t === "categorical" || t === "boolean") rawBuckets["tab-category"].push(c);
            else if (t === "datetime") rawBuckets["tab-time"].push(c);
            else if (t === "free_text") rawBuckets["tab-text"].push(c);
        });

        for (const [tabId, list] of Object.entries(rawBuckets)) {
            const filtered = list.filter(c => !state.keyFindingCols.has(c));
            state.tabQueues[tabId] = filtered.length > 0 ? filtered : list;
        }

        document.getElementById("tab-btn-numeric")?.classList.toggle("hidden", state.tabQueues["tab-numeric"].length === 0);
        document.getElementById("tab-btn-category")?.classList.toggle("hidden", state.tabQueues["tab-category"].length === 0);
        document.getElementById("tab-btn-time")?.classList.toggle("hidden", state.tabQueues["tab-time"].length === 0);
        document.getElementById("tab-btn-text")?.classList.toggle("hidden", rawBuckets["tab-text"].length === 0);
    }

    function switchTab(targetTabId) {
        state.activeTab = targetTabId;
        destroyActiveTabCharts();

        document.querySelectorAll(".profiler-tabs-wrapper .tab-btn").forEach(btn => {
            btn.classList.toggle("active", btn.dataset.target === targetTabId);
        });
        document.querySelectorAll("#profiler-report-view .tab-content").forEach(sec => {
            sec.classList.toggle("hidden", sec.id !== targetTabId);
        });
        Bulb.setSection(TAB_CATEGORY_LABELS[targetTabId] || "Data Profiler");

        if (targetTabId === "tab-overview") {
            document.getElementById("btn-load-more")?.classList.add("hidden");
            renderOverviewTab();
        } else if (targetTabId === "tab-text") {
            renderSentimentFuelBar();
            syncTextTabGrid();
        } else {
            const gridEl = document.getElementById(targetTabId.replace("tab-", "grid-"));
            if (gridEl) gridEl.innerHTML = "";
            state.tabLoadedCount[targetTabId] = 0;
            loadNextBatchForActiveTab(true);
        }
    }

    function createFeatureChartCard(col, scope = "main") {
        const info = state.profileData.columns[col] || {};
        const safeId = `${scope}-${safeKey(col)}`;
        return ChartRenderer.createFeatureCardDOM(
            col,
            info,
            safeId,
            (newMode) => renderFeatureChartOnCanvas(col, scope, newMode),
            (colName) => Bulb.openForFeature(colName)
        );
    }

    function renderFeatureChartOnCanvas(col, scope = "main", mode = "hist") {
        const info = state.profileData.columns[col] || {};
        const charts = state.profileData.charts || {};
        const safeId = `${scope}-${safeKey(col)}`;
        const isCompare = scope === "compare";

        const cfg = ChartRenderer.buildFeatureChartConfig(col, info, charts, mode, {
            onNumericBinClick: (cName, minV, maxV) => openNumericBinSheetModal(cName, minV, maxV),
            onCategoryClick: (cName, skipCount) => openCategoryDataSheetModal(cName, skipCount),
            onTextOtherClick: (cName, sentMode, otherItems) => {
                const rowsHtml = otherItems.map(it => `
                    <tr>
                        <td style="color:var(--text-muted); font-weight:600;">#${it.rank}</td>
                        <td style="font-weight:600; color:var(--text-main);">${esc(it.value)}</td>
                        <td style="text-align:right; font-weight:700; color:var(--accent);">${it.count.toLocaleString()}</td>
                    </tr>
                `).join("");
                openInfoSheetModal(
                    `Other Keywords & Phrases (${cName} — ${sentMode.toUpperCase()})`,
                    `Remaining extracted terms beyond Top 15`,
                    ["#", "Keyword / Phrase", "Mentions"],
                    rowsHtml
                );
            }
        });

        if (cfg) mountChartInWrapper(`wrap-${safeId}`, `canvas-${safeId}`, cfg, isCompare);
    }

    function renderSentimentFuelBar() {
        const bar = document.getElementById("sentiment-fuel-bar");
        if (!bar) return;

        const cols = state.profileData?.columns || {};
        const freeTextCols = Object.keys(cols).filter(c => !cols[c].is_constant && !isUnnamedCol(c) && cols[c].column_type === "free_text");

        if (!freeTextCols.length) {
            bar.classList.add("hidden");
            return;
        }

        bar.classList.remove("hidden");
        bar.innerHTML = `
            <div>
                <div style="font-weight: 700; font-size: 0.92rem; color: var(--text-main);">SentimentIQ Review Columns</div>
                <div style="font-size: 0.8rem; color: var(--text-muted);">Select which text columns contain customer feedback/reviews (exclude URLs or addresses).</div>
            </div>
            <div class="sentiment-fuel-chips">
                ${freeTextCols.map(c => {
                    const checked = state.sentimentCols.has(c);
                    return `
                        <label class="sentiment-fuel-chip ${checked ? "selected" : ""}">
                            <input type="checkbox" value="${esc(c)}" ${checked ? "checked" : ""}>
                            <span>${esc(c)}</span>
                        </label>
                    `;
                }).join("")}
            </div>
        `;

        bar.querySelectorAll("input[type='checkbox']").forEach(cb => {
            cb.onchange = () => {
                if (cb.checked) state.sentimentCols.add(cb.value);
                else state.sentimentCols.delete(cb.value);
                cb.closest(".sentiment-fuel-chip")?.classList.toggle("selected", cb.checked);
                state.isSaved = false;
                updateHeaderBadges();
                syncTextTabGrid();
            };
        });
    }

    function syncTextTabGrid() {
        const gridEl = document.getElementById("grid-text");
        if (!gridEl) return;

        destroyActiveTabCharts();
        gridEl.innerHTML = "";

        const cols = state.profileData?.columns || {};
        const orderedSelected = Object.keys(cols)
            .filter(c => !cols[c].is_constant && !isUnnamedCol(c) && cols[c].column_type === "free_text" && state.sentimentCols.has(c))
            .sort((a, b) => (cols[b].priority_score || 0) - (cols[a].priority_score || 0));

        state.tabQueues["tab-text"] = orderedSelected;
        state.tabLoadedCount["tab-text"] = 0;

        if (!orderedSelected.length) {
            gridEl.innerHTML = `<div class="chart-card span-full" style="text-align: center; padding: 2.5rem; color: var(--text-muted);">No review columns selected. Check one or more columns above to view sentiment &amp; keyword charts.</div>`;
            document.getElementById("btn-load-more")?.classList.add("hidden");
            return;
        }

        loadNextBatchForActiveTab(true);
    }

    function loadNextBatchForActiveTab(isInitial = false) {
        const tabId = state.activeTab;
        const queue = state.tabQueues[tabId] || [];
        const total = queue.length;
        const currentLoaded = state.tabLoadedCount[tabId] || 0;
        const gridEl = document.getElementById(tabId.replace("tab-", "grid-"));
        if (!gridEl) return;

        gridEl.querySelectorAll(".chart-card.span-full").forEach(el => el.classList.remove("span-full"));

        const nextSliceCount = isInitial ? (total <= 18 ? total : 12) : 6;
        const slice = queue.slice(currentLoaded, currentLoaded + nextSliceCount);

        slice.forEach(col => {
            const cardEl = createFeatureChartCard(col, "main");
            gridEl.appendChild(cardEl);
            renderFeatureChartOnCanvas(col, "main", "hist");
        });

        state.tabLoadedCount[tabId] = currentLoaded + slice.length;
        const nowLoaded = state.tabLoadedCount[tabId];

        const allCards = gridEl.querySelectorAll(".chart-card");
        if (allCards.length % 2 === 1) {
            allCards[allCards.length - 1].classList.add("span-full");
        }

        const loadMoreBtn = document.getElementById("btn-load-more");
        if (loadMoreBtn) {
            if (nowLoaded < total) {
                loadMoreBtn.textContent = `Load More Charts (Showing ${nowLoaded} of ${total})`;
                loadMoreBtn.classList.remove("hidden");
            } else {
                loadMoreBtn.classList.add("hidden");
            }
        }
    }

    function renderOverviewTab() {
        const grid = document.getElementById("grid-overview");
        if (!grid) return;
        grid.innerHTML = "";

        const charts = state.profileData.charts || {};
        const stats = state.profileData.stats || {};
        const colsProfile = state.profileData.columns || {};

        if (charts.dtype_pie_chart?.labels?.length) {
            const dLabels = charts.dtype_pie_chart.labels;
            const dVals = charts.dtype_pie_chart.values;
            const card = document.createElement("div");
            card.className = "chart-card span-full";
            card.innerHTML = `
                <div class="chart-card-header">
                    <div>
                        <div class="chart-card-title">Column Data Types Breakdown</div>
                        <div class="chart-card-meta">Click any slice to view the list of columns in that data type</div>
                    </div>
                </div>
                <div id="wrap-ov-dtype" style="height: 250px; position: relative;"></div>
            `;
            grid.appendChild(card);
            mountChartInWrapper("wrap-ov-dtype", "ov-dtype-pie", ChartRenderer.buildDtypeDonutConfig(dLabels, dVals, openDtypeColumnsModal));
        }

        if ((stats.total_missing || 0) > 0 && charts.missing_bar_chart?.labels?.length) {
            const rawLabels = charts.missing_bar_chart.labels;
            const rawValues = charts.missing_bar_chart.values;
            const allPairs = rawLabels
                .map((l, i) => ({ label: l, val: rawValues[i], pct: colsProfile[l]?.null_pct ?? 0 }))
                .filter(p => !isUnnamedCol(p.label));

            const displayPairs = allPairs.slice(0, 15);
            const otherPairs = allPairs.slice(15);
            if (otherPairs.length > 0) {
                const remCount = otherPairs.reduce((acc, x) => acc + x.val, 0);
                displayPairs.push({ label: "Other", val: remCount, isOther: true, otherCount: otherPairs.length });
            }

            const card = document.createElement("div");
            card.className = "chart-card span-full";
            card.innerHTML = `
                <div class="chart-card-header">
                    <div>
                        <div class="chart-card-title">Missing Values by Column</div>
                        <div class="chart-card-meta">Showing ${Math.min(15, allPairs.length)} of ${allPairs.length} affected columns</div>
                    </div>
                </div>
                <div id="wrap-ov-missing" style="height: 270px; position: relative;"></div>
            `;
            grid.appendChild(card);
            mountChartInWrapper("wrap-ov-missing", "ov-missing-bar", ChartRenderer.buildMissingBarConfig(displayPairs, () => openOtherMissingColumnsModal(otherPairs)));
        }

        const hmCard = document.createElement("div");
        hmCard.className = "chart-card span-full";
        const validColKeysForBool = Object.keys(colsProfile).filter(c => !isUnnamedCol(c));
        const hasBooleanCols = validColKeysForBool.some(c => colsProfile[c].column_type === "boolean");
        const boolToggleHtml = hasBooleanCols ? `
            <label style="display: flex; align-items: center; gap: 0.4rem; font-size: 0.85rem; cursor: pointer; font-weight: 600; color: var(--text-main);">
                <input type="checkbox" id="toggle-heatmap-bool" ${state.heatmapIncludeBool ? "checked" : ""}> Include True/False Variables
            </label>
        ` : "";

        hmCard.innerHTML = `
            <div class="chart-card-header" style="flex-wrap: wrap; gap: 1rem;">
                <div>
                    <div class="chart-card-title">Pearson Correlation Heatmap</div>
                    <div class="chart-card-meta">Top priority numeric features (or custom selection)</div>
                </div>
                <div style="display: flex; align-items: center; gap: 1rem;">
                    ${boolToggleHtml}
                    <button id="btn-customize-heatmap" class="btn-secondary" style="padding: 0.35rem 0.8rem; font-size: 0.82rem;">⚙️ Customize Columns</button>
                </div>
            </div>
            <div id="heatmap-table-container" style="overflow-x: auto; padding-top: 0.5rem;"></div>
        `;
        grid.appendChild(hmCard);

        renderHeatmapMatrix();

        document.getElementById("toggle-heatmap-bool")?.addEventListener("change", (e) => {
            state.heatmapIncludeBool = e.target.checked;
            state.customHeatmapData = null;
            renderHeatmapMatrix();
        });
        document.getElementById("btn-customize-heatmap")?.addEventListener("click", openCustomHeatmapModal);
    }

    function renderHeatmapMatrix() {
        const container = document.getElementById("heatmap-table-container");
        const charts = state.profileData.charts || {};
        const hm = state.customHeatmapData || (state.heatmapIncludeBool ? charts.correlation_heatmap_with_bool : charts.correlation_heatmap);
        ChartRenderer.renderHeatmapTable(container, hm);
    }

    // =========================================================================
    // 6. DATA SHEET MODALS (Dtypes, Missing, Category, Numeric Bins, Duplicates)
    // =========================================================================
    function openInfoSheetModal(titleText, subtitleText, headers, rowsHtml) {
        const modal = document.getElementById("category-sheet-modal");
        const title = document.getElementById("cat-sheet-title");
        const sub = document.getElementById("cat-sheet-subtitle");
        const searchInput = document.getElementById("cat-sheet-search");
        const table = modal?.querySelector("table");
        if (!modal || !table) return;

        if (title) title.textContent = titleText;
        if (sub) sub.textContent = subtitleText;
        if (searchInput) searchInput.parentElement.style.display = "none";

        table.querySelector("thead").innerHTML = `<tr>${headers.map(h => `<th>${h}</th>`).join("")}</tr>`;
        table.querySelector("tbody").innerHTML = rowsHtml;
        modal.classList.remove("hidden");
    }

    function openDtypeColumnsModal(dtypeLabel) {
        const typeMap = { "Numeric": "numeric", "Categorical": "categorical", "Datetime": "datetime", "Boolean": "boolean", "Free Text": "free_text" };
        const targetType = typeMap[dtypeLabel] || dtypeLabel.toLowerCase();
        const cols = state.profileData.columns || {};
        const matched = Object.keys(cols).filter(c => !isUnnamedCol(c) && cols[c].column_type === targetType);

        const rowsHtml = matched.map((c, i) => `
            <tr>
                <td style="color:var(--text-muted); font-weight:600;">#${i + 1}</td>
                <td style="font-weight:600; color:var(--text-main);">${esc(c)}</td>
                <td>${cols[c].nunique}</td>
                <td style="color:${cols[c].null_pct > 0 ? "var(--danger)" : "#10b981"}; font-weight:600;">${cols[c].null_pct}% (${cols[c].null_count})</td>
            </tr>
        `).join("");

        openInfoSheetModal(
            `${dtypeLabel} Columns (${matched.length})`,
            `Click any feature in Explorer to compare distributions`,
            ["#", "Column Name", "Unique Values", "Missing (Nulls)"],
            rowsHtml
        );
    }

    function openOtherMissingColumnsModal(otherPairs) {
        const cols = state.profileData.columns || {};
        const rowsHtml = otherPairs.map((p, i) => `
            <tr>
                <td style="color:var(--text-muted); font-weight:600;">#${i + 16}</td>
                <td style="font-weight:600; color:var(--text-main);">${esc(p.label)}</td>
                <td style="color:var(--danger); font-weight:700;">${p.val.toLocaleString()}</td>
                <td>${cols[p.label]?.null_pct ?? "—"}%</td>
            </tr>
        `).join("");

        openInfoSheetModal(
            `Other Columns with Missing Values (${otherPairs.length})`,
            `Additional columns with null/empty cells beyond the Top 15`,
            ["#", "Column Name", "Missing Cells", "Null %"],
            rowsHtml
        );
    }

    function initDataSheetModal(colName, titleText, subText, valHeader, shareHeader, searchPlaceholder) {
        const modal = document.getElementById("category-sheet-modal");
        const title = document.getElementById("cat-sheet-title");
        const sub = document.getElementById("cat-sheet-subtitle");
        const searchInput = document.getElementById("cat-sheet-search");
        const table = modal?.querySelector("table");
        if (!modal || !table) return null;

        state.catSheetColumn = colName;
        if (searchInput) {
            searchInput.parentElement.style.display = "block";
            searchInput.value = "";
            searchInput.placeholder = searchPlaceholder;
        }
        table.querySelector("thead").innerHTML = `
            <tr>
                <th style="width: 70px;">#</th>
                <th>${valHeader}</th>
                <th style="text-align: right;">Count</th>
                <th style="text-align: right;">${shareHeader}</th>
            </tr>
        `;
        const tbody = table.querySelector("tbody");
        tbody.id = "cat-sheet-tbody";
        if (title) title.textContent = titleText;
        if (sub) sub.textContent = subText;
        tbody.innerHTML = `<tr><td colspan="4" style="text-align:center; padding:2rem; color:var(--text-muted);">Loading breakdown...</td></tr>`;
        modal.classList.remove("hidden");
        return { sub, tbody };
    }

    async function openCategoryDataSheetModal(colName, skipTopCount = 0) {
        if (!state.uploadId) return;
        const ui = initDataSheetModal(
            colName,
            skipTopCount > 0 ? `Other Categories: ${colName}` : `All Categories: ${colName}`,
            "Loading categories...",
            "Category Value",
            "Share (%)",
            "Search category value..."
        );
        if (!ui) return;

        try {
            const res = await engineApi(`/api/uploads/${state.uploadId}/column-values/${encodeURIComponent(colName)}`);
            const allItems = res.items || [];
            state.catSheetItems = skipTopCount > 0 ? allItems.slice(skipTopCount) : allItems;
            if (ui.sub) {
                ui.sub.textContent = skipTopCount > 0
                    ? `Showing ${state.catSheetItems.length.toLocaleString()} remaining categories (excluding Top ${skipTopCount} shown on chart)`
                    : `Showing all ${state.catSheetItems.length.toLocaleString()} categories`;
            }
            renderCategoryDataSheetRows("");
        } catch (err) {
            state.catSheetItems = [];
            renderCategoryDataSheetRows("");
        }
    }

    async function openNumericBinSheetModal(colName, minVal, maxVal) {
        if (!state.uploadId) return;
        const ui = initDataSheetModal(
            colName,
            `Bin Explorer: ${colName}`,
            `Fetching exact values between ${minVal.toLocaleString()} and ${maxVal.toLocaleString()}...`,
            "Exact Value",
            "Share in Bin (%)",
            "Search exact numeric value..."
        );
        if (!ui) return;

        try {
            const url = `/api/uploads/${encodeURIComponent(state.uploadId)}/numeric-bin-values?col_name=${encodeURIComponent(colName)}&min_val=${encodeURIComponent(minVal)}&max_val=${encodeURIComponent(maxVal)}`;
            const res = await engineApi(url);
            state.catSheetItems = res.items || [];
            if (ui.sub) ui.sub.textContent = `Showing ${state.catSheetItems.length.toLocaleString()} unique values within range ${minVal.toLocaleString()} – ${maxVal.toLocaleString()} (Total Records: ${(res.total_in_bin || 0).toLocaleString()})`;
            renderCategoryDataSheetRows("");
        } catch (err) {
            if (ui.sub) ui.sub.textContent = `Could not load bin values`;
            ui.tbody.innerHTML = `<tr><td colspan="4" style="text-align:center; padding:2rem; color:var(--danger); font-weight:600;">⚠️ Error: ${esc(err.message || "Failed to fetch bin values")}</td></tr>`;
        }
    }

    function renderCategoryDataSheetRows(query = "") {
        const tbody = document.getElementById("cat-sheet-tbody");
        if (!tbody) return;
        const q = query.trim().toLowerCase();
        const filtered = q
            ? state.catSheetItems.filter(it => it.value.toLowerCase().includes(q))
            : state.catSheetItems;

        if (!filtered.length) {
            tbody.innerHTML = `<tr><td colspan="4" style="text-align:center; padding:2rem; color:var(--text-muted);">No matching values found.</td></tr>`;
            return;
        }

        tbody.innerHTML = filtered.map(it => `
            <tr>
                <td style="color: var(--text-muted); font-weight: 600;">#${it.rank}</td>
                <td style="font-weight: 600; color: var(--text-main); word-break: break-word;">${esc(it.value)}</td>
                <td style="text-align: right; font-weight: 700; color: var(--accent);">${it.count.toLocaleString()}</td>
                <td style="text-align: right; color: var(--text-muted);">${typeof it.pct === "number" ? it.pct + "%" : it.pct}</td>
            </tr>
        `).join("");
    }

    // =========================================================================
    // 7. ALL FEATURES EXPLORER & 1-TO-6 COMPARE POPUP
    // =========================================================================
    function renderFeatureExplorer() {
        const grid = document.getElementById("explorer-checkbox-grid");
        const hint = document.getElementById("explorer-hint");
        const compareBtn = document.getElementById("btn-compare-selected");
        if (!grid) return;

        const cols = state.profileData.columns || {};
        const allCols = Object.keys(cols).filter(c => !cols[c].is_constant && !isUnnamedCol(c));

        const filtered = allCols.filter(c => {
            const t = cols[c].column_type;
            const typeMatch = state.explorerFilterType === "all"
                || (state.explorerFilterType === "categorical" && (t === "categorical" || t === "boolean"))
                || t === state.explorerFilterType;
            const searchMatch = c.toLowerCase().includes(state.explorerSearchQuery.toLowerCase());
            return typeMatch && searchMatch;
        });

        grid.innerHTML = "";
        const selectedCount = state.selectedCompareCols.size;
        const capReached = selectedCount >= 6;

        if (hint) {
            hint.textContent = capReached
                ? "⚠️ Max 6 features can be compared at once (6/6 selected)."
                : `Select up to 6 features (${selectedCount}/6 selected).`;
            hint.style.color = capReached ? "#b45309" : "var(--text-muted)";
        }

        if (compareBtn) {
            compareBtn.classList.toggle("hidden", selectedCount === 0);
            compareBtn.textContent = `View / Compare Selected (${selectedCount})`;
        }

        const syncExplorerSelectionUI = () => {
            const count = state.selectedCompareCols.size;
            const isCapped = count >= 6;
            if (hint) {
                hint.textContent = isCapped
                    ? "⚠️ Max 6 features can be compared at once (6/6 selected)."
                    : `Select up to 6 features (${count}/6 selected).`;
                hint.style.color = isCapped ? "#b45309" : "var(--text-muted)";
            }
            if (compareBtn) {
                compareBtn.classList.toggle("hidden", count === 0);
                compareBtn.textContent = `View / Compare Selected (${count})`;
            }
            grid.querySelectorAll(".explorer-col-chip").forEach(chip => {
                const colName = chip.dataset.col;
                const box = chip.querySelector("input[type='checkbox']");
                const active = state.selectedCompareCols.has(colName);
                const disabled = !active && isCapped;
                if (box) {
                    box.checked = active;
                    box.disabled = disabled;
                }
                chip.style.borderColor = active ? "var(--accent)" : "var(--border)";
                chip.style.background = active ? "#eef2ff" : "white";
                chip.style.cursor = disabled ? "not-allowed" : "pointer";
                chip.style.opacity = disabled ? "0.5" : "1";
            });
        };

        filtered.forEach(c => {
            const isChecked = state.selectedCompareCols.has(c);
            const isDisabled = !isChecked && capReached;
            const lbl = document.createElement("div");
            lbl.className = "explorer-col-chip";
            lbl.dataset.col = c;
            lbl.style.cssText = `display: flex; align-items: center; gap: 0.5rem; padding: 0.5rem 0.75rem; border: 1px solid ${isChecked ? "var(--accent)" : "var(--border)"}; border-radius: 8px; background: ${isChecked ? "#eef2ff" : "white"}; cursor: ${isDisabled ? "not-allowed" : "pointer"}; opacity: ${isDisabled ? "0.5" : "1"}; font-size: 0.85rem; user-select: none;`;
            lbl.innerHTML = `
                <input type="checkbox" autocomplete="off" tabindex="-1" style="pointer-events: none;" ${isChecked ? "checked" : ""} ${isDisabled ? "disabled" : ""}>
                <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap; pointer-events: none;" title="${esc(c)}">${esc(c)}</span>
            `;
            lbl.addEventListener("click", (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (state.selectedCompareCols.has(c)) {
                    state.selectedCompareCols.delete(c);
                } else if (state.selectedCompareCols.size < 6) {
                    state.selectedCompareCols.add(c);
                }
                syncExplorerSelectionUI();
            });
            grid.appendChild(lbl);
        });
    }

    function openComparePopup() {
        ensureAuxiliaryModals();
        const selected = Array.from(state.selectedCompareCols);
        const n = selected.length;
        if (n === 0) return;

        destroyCompareCharts();
        const modal = document.getElementById("compare-popup-modal");
        const grid = document.getElementById("compare-popup-grid");
        const title = document.getElementById("compare-popup-title");
        if (!modal || !grid) return;

        if (title) title.textContent = `Inspecting ${n} Feature${n > 1 ? "s" : ""}: ${selected.join(", ")}`;
        grid.innerHTML = "";

        if (n === 1) grid.style.gridTemplateColumns = "1fr";
        else if (n === 2) grid.style.gridTemplateColumns = "repeat(2, 1fr)";
        else if (n === 3) grid.style.gridTemplateColumns = "repeat(3, 1fr)";
        else if (n === 4) grid.style.gridTemplateColumns = "repeat(2, 1fr)";
        else if (n === 5) grid.style.gridTemplateColumns = "repeat(6, 1fr)";
        else grid.style.gridTemplateColumns = "repeat(3, 1fr)";

        selected.forEach((col, idx) => {
            const card = createFeatureChartCard(col, "compare");
            if (n === 5) {
                if (idx < 3) card.style.gridColumn = "span 2";
                else if (idx === 3) card.style.gridColumn = "2 / 4";
                else if (idx === 4) card.style.gridColumn = "4 / 6";
            }
            grid.appendChild(card);
        });

        modal.classList.remove("hidden");
        setTimeout(() => {
            selected.forEach(col => {
                const defaultMode = state.profileData.columns?.[col]?.column_type === "free_text" ? "negative" : "hist";
                renderFeatureChartOnCanvas(col, "compare", defaultMode);
            });
        }, 30);
    }

    // =========================================================================
    // 8. ORION SUMMARY, DUPLICATES INSPECTOR, CUSTOM HEATMAP & PDF EXPORT
    // =========================================================================
    function populateOrionCard(rawOrionData, isCached = false) {
        if (!rawOrionData) return;
        const body = document.getElementById("orion-summary-body");
        const gradeEl = document.getElementById("orion-grade");
        const narEl = document.getElementById("orion-narrative");
        const btn = document.getElementById("btn-orion-summary");

        const data = typeof rawOrionData === "string" ? JSON.parse(rawOrionData) : rawOrionData;
        const grade = data.grade || "A";
        if (gradeEl) {
            gradeEl.textContent = grade;
            gradeEl.style.color = (grade === "A" || grade === "B") ? "#10b981" : (grade === "C" ? "#f59e0b" : "#ef4444");
        }
        if (narEl) {
            const paras = String(data.summary || "").split("\n\n").filter(Boolean);
            narEl.innerHTML = paras.map(p => `<p style="margin-bottom: 0.75rem;">${esc(p)}</p>`).join("");
        }
        if (body) body.classList.remove("hidden");
        
        const noteBtn = document.getElementById("btn-prof-add-advice-note");
        if (noteBtn) {
            noteBtn.classList.remove("hidden");
            const alreadyAdded = Bulb.hasNoteForContext("Orion Executive Narrative");
            noteBtn.disabled = alreadyAdded;
            noteBtn.textContent = alreadyAdded ? "Added to Notes ✓" : "Add to Notes";
        }

        if (btn) {
            btn.disabled = false;
            btn.textContent = isCached ? "Orion Summary" : "Orion Summary Ready";
        }
    }

    async function triggerOrionSummary() {
        if (!state.uploadId) return;
        const btn = document.getElementById("btn-orion-summary");
        if (btn) { btn.disabled = true; btn.textContent = "Analyzing with Orion..."; }
        try {
            const res = await engineApi("/api/ai/story", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ upload_id: state.uploadId })
            });
            populateOrionCard(res.data, res.source === "cache");
        } catch (err) {
            notify("Error", "error");
            if (btn) { btn.disabled = false; btn.textContent = "Generate Orion Summary"; }
        }
    }

    async function openDuplicatesModal() {
        if (!state.uploadId) return;
        const modal = document.getElementById("duplicates-modal");
        document.getElementById("dup-modal-title").textContent = "Duplicate Rows Inspector";
        modal?.classList.remove("hidden");

        try {
            const res = await engineApi(`/api/uploads/${state.uploadId}/duplicates?page=1`);
            state.inspectorData = res.data || [];
            state.inspectorPage = 1;
            document.getElementById("dup-modal-subtitle").textContent = `Total Duplicate Rows: ${res.total_duplicates} (Showing sample of ${res.showing_sample})`;
            renderInspectorTablePage();
        } catch (err) {
            notify(err.message, "error");
        }
    }

    function renderInspectorTablePage() {
        const thead = document.getElementById("dup-modal-thead");
        const tbody = document.getElementById("dup-modal-tbody");
        const pageInfo = document.getElementById("dup-page-info");
        const btnPrev = document.getElementById("btn-dup-prev");
        const btnNext = document.getElementById("btn-dup-next");
        if (!thead || !tbody) return;

        const rows = state.inspectorData;
        if (!rows.length) {
            thead.innerHTML = "";
            tbody.innerHTML = `<tr><td style="text-align: center; padding: 2rem; color: var(--text-muted);">Zero duplicate rows found in this dataset!</td></tr>`;
            if (pageInfo) pageInfo.textContent = "0 rows";
            if (btnPrev) { btnPrev.disabled = true; btnPrev.style.cursor = "default"; }
            if (btnNext) { btnNext.disabled = true; btnNext.style.cursor = "default"; }
            return;
        }

        const pageSize = 5;
        const totalPages = Math.ceil(rows.length / pageSize);
        state.inspectorPage = Math.max(1, Math.min(state.inspectorPage, totalPages));

        const slice = rows.slice((state.inspectorPage - 1) * pageSize, state.inspectorPage * pageSize);
        const colNames = Object.keys(rows[0]).filter(c => !isUnnamedCol(c));

        thead.innerHTML = `<tr>
            <th style="width: 50px; text-align: center; white-space: nowrap;">#</th>
            ${colNames.map(c => `<th style="white-space: nowrap; max-width: 220px; overflow: hidden; text-overflow: ellipsis;" title="${esc(c)}">${esc(c)}</th>`).join("")}
        </tr>`;

        const cellStyle = "max-width: 220px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; padding: 0.75rem 1.25rem; vertical-align: middle;";

        tbody.innerHTML = slice.map((r, idx) => {
            const rowNum = (state.inspectorPage - 1) * pageSize + idx + 1;
            const cellsHtml = colNames.map(c => {
                const val = r[c];
                if (val === null || val === undefined) return `<td style="${cellStyle}"><i style="color:#94a3b8">null</i></td>`;
                const safeVal = esc(val);
                return `<td style="${cellStyle}" title="${safeVal}">${safeVal}</td>`;
            }).join("");
            return `<tr><td style="text-align: center; color: var(--text-muted); font-weight: 600; font-size: 0.85rem;">${rowNum}</td>${cellsHtml}</tr>`;
        }).join("");

        if (pageInfo) pageInfo.textContent = `Page ${state.inspectorPage} of ${totalPages} (${rows.length} sample rows)`;

        const isFirst = state.inspectorPage <= 1;
        const isLast = state.inspectorPage >= totalPages;
        if (btnPrev) {
            btnPrev.disabled = isFirst;
            btnPrev.style.setProperty("cursor", isFirst ? "default" : "pointer", "important");
            btnPrev.style.opacity = isFirst ? "0.45" : "1";
        }
        if (btnNext) {
            btnNext.disabled = isLast;
            btnNext.style.setProperty("cursor", isLast ? "default" : "pointer", "important");
            btnNext.style.opacity = isLast ? "0.45" : "1";
        }
    }

    function openCustomHeatmapModal() {
        const modal = document.getElementById("heatmap-custom-modal");
        const listEl = document.getElementById("heatmap-cols-list");
        if (!modal || !listEl) return;

        const cols = state.profileData.columns || {};
        const eligible = Object.keys(cols).filter(c => !cols[c].is_constant && !isUnnamedCol(c) && (cols[c].column_type === "numeric" || cols[c].column_type === "boolean"));
        listEl.innerHTML = "";

        eligible.forEach((c, idx) => {
            const lbl = document.createElement("label");
            lbl.style.cssText = "display: flex; align-items: center; gap: 0.4rem; font-size: 0.84rem; cursor: pointer;";
            lbl.innerHTML = `<input type="checkbox" value="${esc(c)}" ${idx < 10 ? "checked" : ""}> <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(c)}</span>`;
            listEl.appendChild(lbl);
        });

        modal.classList.remove("hidden");
    }

    async function applyCustomHeatmap() {
        const checked = Array.from(document.querySelectorAll("#heatmap-cols-list input:checked")).map(i => i.value);
        if (checked.length < 2 || checked.length > 20) return notify("Select 2-20 Columns", "error");
        try {
            const res = await engineApi(`/api/uploads/${state.uploadId}/heatmap`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ upload_id: state.uploadId, columns: checked, include_bool: true })
            });
            state.customHeatmapData = res.heatmap;
            document.getElementById("heatmap-custom-modal")?.classList.add("hidden");
            renderHeatmapMatrix();
            notify("Updated", "success");
        } catch (err) {
            notify(err.message, "error");
        }
    }

    function runQuickPrintExport() {
        document.getElementById("export-pdf-modal")?.classList.add("hidden");
        window.print();
    }

    async function runDeepComprehensiveExport() {
        document.getElementById("export-pdf-modal")?.classList.add("hidden");
        if (!state.uploadId) return;

        Progress.start("Compiling Comprehensive PDF Report...", "45% • Generating server-side tabular & mini-chart dump...", 45);
        try {
            const res = await engineApi(`/api/uploads/${state.uploadId}/export-comprehensive-pdf`, { method: "POST" });
            Progress.complete("Comprehensive PDF Ready!", "100% • Report downloaded");
            if (res.download_url) {
                const cleanBase = state.filename.replace(/\.[^/.]+$/, "");
                triggerDownload(res.download_url, `${cleanBase}_Comprehensive_Report.pdf`);
            }
            notify("Downloaded", "success");
        } catch (err) {
            Progress.hide();
            notify("Error", "error");
        }
    }

    // =========================================================================
    // 9. PUBLIC ENTRYPOINT & LISTENERS
    // =========================================================================
    function openSession(payload, options = {}) {
        ensureAuxiliaryModals();
        destroyActiveTabCharts();
        destroyCompareCharts();

        state.uploadId = options.uploadId || payload.upload_id || state.uploadId;
        state.filename = options.filename || payload.filename || "dataset.csv";
        state.profileData = {
            stats: payload.stats,
            columns: payload.columns,
            charts: payload.charts
        };
        state.isSaved = Boolean(options.isCached || payload.source === "cache");
        state.isCleaned = Boolean(options.isCleaned);
        state.selectedCompareCols.clear();
        state.customHeatmapData = null;

        const colsObj = payload.columns || {};
        const allFreeText = Object.keys(colsObj).filter(c => !colsObj[c].is_constant && !isUnnamedCol(c) && colsObj[c].column_type === "free_text");
        if (Array.isArray(payload.sentiment_columns)) {
            state.sentimentCols = new Set(payload.sentiment_columns.filter(c => allFreeText.includes(c)));
        } else {
            const reviewNameRe = /(review|feedback|comment|opinion|testimonial|experience|remark|complaint|description|summary|title|text|body|message|note)/i;
            const nonReviewRe = /(url|link|href|id|key|code|price|cost|amount|category|categories|tag|address|street|zip|pin|phone|email|date|time)/i;
            const smartMatches = allFreeText.filter(c => reviewNameRe.test(c) && !nonReviewRe.test(c));
            state.sentimentCols = new Set(smartMatches);
        }

        window.AppCore.RamCache = window.AppCore.RamCache || {};
        window.AppCore.RamCache[state.uploadId] = {
            columns: state.profileData.columns,
            sentimentCols: Array.from(state.sentimentCols),
            isCleaned: state.isCleaned
        };

        const orionBody = document.getElementById("orion-summary-body");
        const orionBtn = document.getElementById("btn-orion-summary");
        if (payload.orion_cached) {
            populateOrionCard(payload.orion_cached, true);
        } else {
            if (orionBody) orionBody.classList.add("hidden");
            if (orionBtn) {
                orionBtn.disabled = false;
                orionBtn.textContent = "Generate Orion Summary";
            }
        }

        showReportCanvasScreen();
        renderKPIsAndKeyFindings();
        prepareTabQueues();
        renderFeatureExplorer();
        switchTab("tab-overview");

        Bulb.init(state.uploadId, () => {
            state.isSaved = false;
            updateHeaderBadges();
        });
    }

    document.addEventListener("DOMContentLoaded", () => {
        ensureAuxiliaryModals();
        Bulb.setVisible(false);

        const dropZone = document.getElementById("drop-zone");
        if (dropZone) {
            dropZone.addEventListener("click", (e) => {
                if (state.uploadId && state.profileData && !state.isSaved) {
                    e.stopImmediatePropagation();
                    e.preventDefault();
                    notify("Active session in progress close to continue.", "error");
                }
            }, true);
            dropZone.addEventListener("drop", (e) => {
                if (state.uploadId && state.profileData && !state.isSaved) {
                    e.stopImmediatePropagation();
                    e.preventDefault();
                    dropZone.classList.remove("dragover");
                    notify("Active session in progress close to continue.", "error");
                }
            }, true);
        }

        // Unload & Logout guards are handled centrally in app.js

        document.getElementById("btn-resume-session")?.addEventListener("click", showReportCanvasScreen);
        document.getElementById("btn-save-session-main")?.addEventListener("click", saveCurrentSession);
        document.getElementById("btn-header-save")?.addEventListener("click", saveCurrentSession);
        document.getElementById("btn-close-session-main")?.addEventListener("click", triggerCloseSessionFlow);
        document.getElementById("btn-header-close")?.addEventListener("click", triggerCloseSessionFlow);

        document.getElementById("btn-modal-save")?.addEventListener("click", async () => {
            document.getElementById("discard-session-modal")?.classList.add("hidden");
            await saveCurrentSession();
            showUploadWorkspaceScreen();
        });
        document.getElementById("btn-modal-discard")?.addEventListener("click", async () => {
            document.getElementById("discard-session-modal")?.classList.add("hidden");
            await discardCurrentSession();
        });
        document.getElementById("btn-modal-cancel-discard")?.addEventListener("click", () => {
            document.getElementById("discard-session-modal")?.classList.add("hidden");
        });

        // Logout modal buttons wired centrally in app.js

        document.querySelectorAll(".profiler-tabs-wrapper .tab-btn").forEach(btn => {
            btn.addEventListener("click", () => switchTab(btn.dataset.target));
        });
        document.getElementById("btn-load-more")?.addEventListener("click", () => loadNextBatchForActiveTab(false));

        document.getElementById("btn-orion-summary")?.addEventListener("click", triggerOrionSummary);
        const syncProfAdviceBtnState = () => {
            const noteBtn = document.getElementById("btn-prof-add-advice-note");
            if (!noteBtn || noteBtn.classList.contains("hidden")) return;
            const alreadyAdded = Bulb.hasNoteForContext("Orion Executive Narrative");
            noteBtn.disabled = alreadyAdded;
            noteBtn.textContent = alreadyAdded ? "Added to Notes ✓" : "Add to Notes";
        };
        document.addEventListener("bulb:updated", syncProfAdviceBtnState);

        document.getElementById("btn-prof-add-advice-note")?.addEventListener("click", () => {
            if (Bulb.hasNoteForContext("Orion Executive Narrative")) {
                syncProfAdviceBtnState();
                return;
            }
            const grade = document.getElementById("orion-grade")?.textContent?.trim() || "";
            const paras = Array.from(document.querySelectorAll("#orion-narrative p"))
                .map(p => p.textContent.trim())
                .filter(Boolean);
            const summaryText = paras.length
                ? `[Health Grade: ${grade}]\n\n${paras.join("\n\n")}`
                : (document.getElementById("orion-narrative")?.textContent?.trim() || "");

            if (!summaryText) {
                notify("Generate Orion Summary first.", "info");
                return;
            }
            Bulb.openForFeature("Orion Executive Narrative");
            const inp = document.getElementById("bulb-note-input");
            if (inp) inp.value = summaryText;
        });
        document.getElementById("kpi-duplicates-card")?.addEventListener("click", openDuplicatesModal);

        document.getElementById("btn-close-dup-modal")?.addEventListener("click", () => document.getElementById("duplicates-modal")?.classList.add("hidden"));
        document.getElementById("btn-dup-prev")?.addEventListener("click", () => { state.inspectorPage--; renderInspectorTablePage(); });
        document.getElementById("btn-dup-next")?.addEventListener("click", () => { state.inspectorPage++; renderInspectorTablePage(); });

        document.getElementById("btn-close-cat-sheet")?.addEventListener("click", () => document.getElementById("category-sheet-modal")?.classList.add("hidden"));
        document.getElementById("cat-sheet-search")?.addEventListener("input", (e) => renderCategoryDataSheetRows(e.target.value));

        document.getElementById("btn-close-heatmap-modal")?.addEventListener("click", () => document.getElementById("heatmap-custom-modal")?.classList.add("hidden"));
        document.getElementById("btn-reset-heatmap")?.addEventListener("click", () => {
            state.customHeatmapData = null;
            document.getElementById("heatmap-custom-modal")?.classList.add("hidden");
            renderHeatmapMatrix();
        });
        document.getElementById("btn-apply-heatmap")?.addEventListener("click", applyCustomHeatmap);

        document.getElementById("explorer-toggle-header")?.addEventListener("click", (e) => {
            if (e.target.closest("#btn-compare-selected")) return;
            const body = document.getElementById("explorer-body");
            const chev = document.getElementById("explorer-chevron");
            if (body) {
                const isHidden = body.classList.toggle("hidden");
                if (chev) chev.textContent = isHidden ? "▼" : "▲";
            }
        });
        document.getElementById("explorer-search")?.addEventListener("input", (e) => {
            state.explorerSearchQuery = e.target.value;
            renderFeatureExplorer();
        });
        document.querySelectorAll("#explorer-type-pills .fm-toggle-btn").forEach(btn => {
            btn.addEventListener("click", () => {
                document.querySelectorAll("#explorer-type-pills .fm-toggle-btn").forEach(b => b.classList.remove("active"));
                btn.classList.add("active");
                state.explorerFilterType = btn.dataset.ftype;
                renderFeatureExplorer();
            });
        });
        document.getElementById("btn-compare-selected")?.addEventListener("click", openComparePopup);
        document.getElementById("btn-close-compare-popup")?.addEventListener("click", () => {
            destroyCompareCharts();
            document.getElementById("compare-popup-modal")?.classList.add("hidden");
        });

        document.getElementById("btn-export-pdf")?.addEventListener("click", () => {
            document.getElementById("export-pdf-modal")?.classList.remove("hidden");
        });
        document.getElementById("btn-pdf-quick")?.addEventListener("click", runQuickPrintExport);
        document.getElementById("btn-pdf-deep")?.addEventListener("click", runDeepComprehensiveExport);
        document.getElementById("btn-pdf-cancel")?.addEventListener("click", () => {
            document.getElementById("export-pdf-modal")?.classList.add("hidden");
        });

        try {
            const savedRaw = sessionStorage.getItem(STORAGE_KEY);
            if (savedRaw) {
                const saved = JSON.parse(savedRaw);
                if (saved && saved.uploadId) {
                    engineApi(`/api/uploads/${saved.uploadId}/profile`).then(data => {
                        openSession(data, {
                            uploadId: saved.uploadId,
                            filename: saved.filename,
                            isCached: saved.isSaved || data.source === "cache",
                            isCleaned: saved.isCleaned
                        });
                    }).catch(() => sessionStorage.removeItem(STORAGE_KEY));
                }
            }
        } catch (e) {}
    });

    const api = {
        openSession,
        showUploadWorkspaceScreen,
        syncWorkspaceState,
        saveSession: saveCurrentSession,
        discardSession: discardCurrentSession,
        getSelectedSentimentCols: () => Array.from(state.sentimentCols),
        hasUnsavedSession: () => Boolean(state.uploadId && state.profileData && !state.isSaved),
        getActiveUploadId: () => state.uploadId
    };

    window.ProfilerEngine = api;
    window.ChartEngine = api; // Backward-compatible alias so app.js works without any changes!
})();
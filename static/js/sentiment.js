/**
 * sentiment.js — SentimentIQ (Voice-of-Customer Semantic Engine & Drill-Down Studio)
 */
window.SentimentEngine = (function () {
    "use strict";

    const { esc, isUnnamedCol, fmtNum, showToast, apiCall, Charts, Progress, Bulb, setSidebarCollapsed, triggerDownload } = window.AppCore;

    const SENTIMENT_META = {
        negative: { label: "Negative", reportTitle: "Negative Report", color: "#f43f5e", bg: "#ffe4e6", text: "#e11d48" },
        positive: { label: "Positive", reportTitle: "Positive Report", color: "#22c55e", bg: "#dcfce7", text: "#16a34a" },
        neutral:  { label: "Neutral",  reportTitle: "Neutral Report",  color: "#64748b", bg: "#f1f5f9", text: "#334155" }
    };

    const state = {
        uploadId: null,
        filename: "dataset.csv",
        isCleaned: false,
        isSaved: false,
        screen: "lobby", // "lobby" | "overview" | "report"
        columnsProfile: {},
        sentimentCols: [],
        selectedCol: "",
        leftTab: "snapshot", // "snapshot" | "keywords"
        activeSentiment: "negative",
        reportCache: {}, // { `${col}:${sentiment}`: apiResponse }
        savedKeys: new Set(), // Tracks which col:sentiment slices are already saved in DB
        chartInstances: new Map()
    };

    // =========================================================================
    // 1. LOBBY, ROOM & BREADCRUMB NAVIGATION
    // =========================================================================
    function syncLobbyState() {
        const navZone = document.getElementById("sent-nav-files-zone");
        const activeCard = document.getElementById("sent-active-session-card");
        const fnEl = document.getElementById("sent-session-filename");
        const isUnsaved = Boolean(state.uploadId && state.sentimentCols.length && !state.isSaved);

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

    function updateHeaderBadges() {
        const fnEl = document.getElementById("sent-room-filename");
        const badgeEl = document.getElementById("sent-room-badge");
        const cleanEl = document.getElementById("sent-room-cleaned");
        const saveBtn = document.getElementById("btn-sent-save-room");
        const saveLobbyBtn = document.getElementById("btn-sent-save-lobby");

        if (fnEl) fnEl.textContent = state.filename;
        if (cleanEl) {
            cleanEl.classList.toggle("hidden", !state.isCleaned);
            cleanEl.style.background = "#dcfce7";
            cleanEl.style.color = "#16a34a";
            cleanEl.style.border = "1px solid #86efac";
            cleanEl.style.boxShadow = "0 0 10px rgba(34, 197, 94, 0.22)";
        }

        if (badgeEl) {
            badgeEl.textContent = state.isSaved ? "Saved Session ✓" : "Unsaved Draft";
            badgeEl.style.background = state.isSaved ? "#dcfce7" : "#fef3c7";
            badgeEl.style.color = state.isSaved ? "#16a34a" : "#b45309";
            badgeEl.style.border = state.isSaved ? "1px solid #86efac" : "1px solid #fde68a";
            badgeEl.style.boxShadow = state.isSaved ? "0 0 10px rgba(34, 197, 94, 0.22)" : "none";
        }
        if (saveBtn) {
            saveBtn.style.display = state.isSaved ? "none" : "inline-block";
            saveBtn.textContent = "Save Session";
        }
        if (saveLobbyBtn) {
            saveLobbyBtn.style.display = state.isSaved ? "none" : "inline-block";
            saveLobbyBtn.textContent = "Save Session";
        }
        syncLobbyState();
    }

    function updateSentimentBreadcrumbs() {
        const bc = document.getElementById("breadcrumbs");
        if (!bc) return;

        if (state.screen === "overview") {
            bc.innerHTML = `
                <span class="breadcrumb-link" id="sent-bc-home">Nexora</span>
                <span class="breadcrumb-separator"> / </span>
                <span class="breadcrumb-static">SentimentIQ</span>
                <span class="breadcrumb-separator"> / </span>
                <span class="current-page breadcrumb-sub">${esc(state.filename)}</span>
            `;
            document.getElementById("sent-bc-home")?.addEventListener("click", exitToSentimentLobby);
        } else if (state.screen === "report") {
            const repLabel = SENTIMENT_META[state.activeSentiment]?.reportTitle || "Sentiment Report";
            bc.innerHTML = `
                <span class="breadcrumb-link" id="sent-bc-home" style="color: var(--text-main); font-weight: 700;">Nexora</span>
                <span class="breadcrumb-separator"> / </span>
                <span class="breadcrumb-link" id="sent-bc-lobby" style="color: var(--text-main); font-weight: 700;">SentimentIQ</span>
                <span class="breadcrumb-separator"> / </span>
                <span class="current-page" style="color: var(--text-muted); font-weight: 500;">${esc(state.filename)} &rarr; ${esc(repLabel)}</span>
            `;
            document.getElementById("sent-bc-home")?.addEventListener("click", exitToSentimentLobby);
            document.getElementById("sent-bc-lobby")?.addEventListener("click", showOverviewSubView);
        } else {
            bc.innerHTML = `<span class="current-page">SentimentIQ</span>`;
        }
    }

    function enterSentimentRoom() {
        setSidebarCollapsed(true, false, true);
        document.querySelectorAll(".content-section").forEach(s => s.classList.add("hidden"));
        document.getElementById("sentiment-room-view")?.classList.remove("hidden");

        Bulb.setVisible(true);
        updateHeaderBadges();
        if (state.screen === "report") {
            showReportSubView();
        } else {
            showOverviewSubView();
        }
    }

    function exitToSentimentLobby() {
        state.screen = "lobby";
        setSidebarCollapsed(false, false, false);
        document.querySelectorAll(".nav-item").forEach(el => el.classList.remove("active"));
        document.getElementById("nav-sentiment")?.classList.add("active");
        document.querySelectorAll(".content-section").forEach(s => s.classList.add("hidden"));
        document.getElementById("sentiment-lobby-view")?.classList.remove("hidden");
        Bulb.setVisible(false);
        updateSentimentBreadcrumbs();
        syncLobbyState();
    }

    function showOverviewSubView() {
        state.screen = "overview";
        document.getElementById("sent-overview-subview")?.classList.remove("hidden");
        document.getElementById("sent-report-subview")?.classList.add("hidden");
        Bulb.setSection(`SentimentIQ • ${state.selectedCol}`);
        updateSentimentBreadcrumbs();
        renderOverviewStage();
    }

    function showReportSubView() {
        state.screen = "report";
        document.getElementById("sent-overview-subview")?.classList.add("hidden");
        document.getElementById("sent-report-subview")?.classList.remove("hidden");
        const repLabel = SENTIMENT_META[state.activeSentiment]?.reportTitle || "Report";
        Bulb.setSection(`SentimentIQ • ${repLabel}`);
        updateSentimentBreadcrumbs();
    }

    // =========================================================================
    // 2. STAGE 1: OVERVIEW (LEFT VoC SNAPSHOT + RIGHT 3-SLICE DONUT)
    // =========================================================================
    function renderOverviewStage(skipDonut = false) {
        const col = state.selectedCol;
        const info = state.columnsProfile[col] || {};
        const dist = info.sentiment_distribution || { positive_pct: 0, neutral_pct: 0, negative_pct: 0 };
        const totalReviews = info.describe?.count || info.non_null_count || 0;
        const avgLen = info.describe?.avg_length || 0;

        // Column Selector (Only shown if > 1 review column exists!)
        const selWrap = document.getElementById("sent-col-selector-wrap");
        const selEl = document.getElementById("sent-col-select");
        if (selWrap && selEl) {
            if (state.sentimentCols.length > 1) {
                selWrap.classList.remove("hidden");
                selEl.innerHTML = state.sentimentCols.map(c =>
                    `<option value="${esc(c)}" ${c === col ? "selected" : ""}>${esc(c)}</option>`
                ).join("");
            } else {
                selWrap.classList.add("hidden");
            }
        }

        // Left Panel Toggle Content
        const leftBody = document.getElementById("sent-left-panel-body");
        if (leftBody) {
            if (state.leftTab === "snapshot") {
                const posPct = Number(dist.positive_pct || 0);
                const negPct = Number(dist.negative_pct || 0);
                const neuPct = Number(dist.neutral_pct || 0);
                const netScore = (posPct - negPct).toFixed(1);
                const netSign = Number(netScore) > 0 ? "+" : "";
                const netColor = Number(netScore) >= 0 ? "#16a34a" : "#e11d48";
                const ratio = negPct > 0 ? `${(posPct / negPct).toFixed(1)}x` : (posPct > 0 ? "∞" : "0x");

                const posSample = info.sentiment_keywords?.positive?.[0]?.word || "positive feedback";
                const negSample = info.sentiment_keywords?.negative?.[0]?.word || "negative feedback";

                leftBody.innerHTML = `
                    <div class="sent-kpi-mini-grid">
                        <div class="sent-mini-stat">
                            <span class="sent-mini-lbl">Valid Reviews</span>
                            <strong class="sent-mini-val">${totalReviews.toLocaleString()}</strong>
                        </div>
                        <div class="sent-mini-stat">
                            <span class="sent-mini-lbl">Avg Length</span>
                            <strong class="sent-mini-val">${Math.round(avgLen)} chars</strong>
                        </div>
                        <div class="sent-mini-stat">
                            <span class="sent-mini-lbl">Net Sentiment</span>
                            <strong class="sent-mini-val" style="color:${netColor};">${netSign}${netScore}%</strong>
                        </div>
                        <div class="sent-mini-stat">
                            <span class="sent-mini-lbl">Pos : Neg Ratio</span>
                            <strong class="sent-mini-val">${ratio}</strong>
                        </div>
                    </div>

                    <div class="sent-pulse-box">
                        <div style="font-size: 0.78rem; font-weight: 700; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.4px; margin-bottom: 0.35rem;">Quick Signal Pulse (Click to Cluster)</div>
                        <div class="sent-pulse-row" data-sent-drill="positive">
                            <span class="sent-dot-pill" style="background:#dcfce7; color:#16a34a; border:1px solid #86efac; box-shadow:0 0 8px rgba(34,197,94,0.2);">Positive (${posPct}%)</span>
                            <span style="font-size: 0.84rem; color: var(--text-main);">Top driver: <strong>"${esc(posSample)}"</strong></span>
                        </div>
                        <div class="sent-pulse-row" data-sent-drill="negative">
                            <span class="sent-dot-pill" style="background:#ffe4e6; color:#e11d48; border:1px solid #fda4af;">Negative (${negPct}%)</span>
                            <span style="font-size: 0.84rem; color: var(--text-main);">Top driver: <strong>"${esc(negSample)}"</strong></span>
                        </div>
                        <div class="sent-pulse-row" data-sent-drill="neutral">
                            <span class="sent-dot-pill" style="background:#f1f5f9; color:#475569; border:1px solid #cbd5e1;">Neutral (${neuPct}%)</span>
                            <span style="font-size: 0.84rem; color: var(--text-muted);">Factual / mixed observations</span>
                        </div>
                    </div>
                `;
                leftBody.querySelectorAll("[data-sent-drill]").forEach(row => {
                    row.addEventListener("click", () => drillIntoSentiment(row.dataset.sentDrill));
                });
            } else {
                const kw = info.sentiment_keywords || {};
                const renderPills = (list, bg, fg) => {
                    const top = (list || []).slice(0, 7);
                    if (!top.length) return `<span style="font-size:0.8rem; color:var(--text-muted);">No distinctive phrases</span>`;
                    return top.map(x => `<span class="sent-kw-pill" style="background:${bg}; color:${fg};">${esc(x.word)} <b>(${x.count})</b></span>`).join("");
                };

                leftBody.innerHTML = `
                    <div style="display: flex; flex-direction: column; gap: 0.85rem;">
                        <div>
                            <div style="font-size: 0.76rem; font-weight: 700; color: #e11d48; margin-bottom: 0.35rem;">NEGATIVE PHRASES</div>
                            <div class="sent-kw-wrap">${renderPills(kw.negative, "#ffe4e6", "#e11d48")}</div>
                        </div>
                        <div>
                            <div style="font-size: 0.76rem; font-weight: 700; color: #16a34a; margin-bottom: 0.35rem;">POSITIVE PHRASES</div>
                            <div class="sent-kw-wrap">${renderPills(kw.positive, "#dcfce7", "#16a34a")}</div>
                        </div>
                        <div>
                            <div style="font-size: 0.76rem; font-weight: 700; color: #475569; margin-bottom: 0.35rem;">NEUTRAL PHRASES</div>
                            <div class="sent-kw-wrap">${renderPills(kw.neutral, "#f1f5f9", "#334155")}</div>
                        </div>
                    </div>
                `;
            }
        }

        if (skipDonut) return;
        // Right Panel: 3-Slice Interactive Donut
        const posVal = Number(dist.positive_pct || 0);
        const negVal = Number(dist.negative_pct || 0);
        const neuVal = Number(dist.neutral_pct || 0);
        const sliceKeys = ["positive", "negative", "neutral"];

        Charts.render("sent-overview-donut", {
            type: "doughnut",
            data: {
                labels: [`Positive (${posVal}%)`, `Negative (${negVal}%)`, `Neutral (${neuVal}%)`],
                datasets: [{
                    data: [posVal, negVal, neuVal],
                    backgroundColor: ["#22c55e", "#f43f5e", "#94a3b8"],
                    borderWidth: 2,
                    borderColor: "#ffffff",
                    cutout: "66%"
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                onHover: (evt, els) => {
                    if (evt?.native?.target) evt.native.target.style.cursor = els.length ? "pointer" : "default";
                },
                onClick: (evt, els) => {
                    if (!els.length) return;
                    const chosen = sliceKeys[els[0].index];
                    if (chosen) drillIntoSentiment(chosen);
                },
                plugins: {
                    legend: { position: "bottom", labels: { padding: 16, font: { size: 12.5, weight: "600" } } },
                    tooltip: {
                        callbacks: {
                            label: (ctx) => ` ${ctx.label} — Click to run Semantic Theme Clustering`
                        }
                    }
                }
            }
        }, state.chartInstances);
    }

    // =========================================================================
    // 3. STAGE 2: DRILL-DOWN REPORT (CLUSTERS + OTHER CARD + AI ADVICE)
    // =========================================================================
    async function drillIntoSentiment(sentimentType) {
        if (!state.uploadId || !state.selectedCol) return;
        state.activeSentiment = sentimentType;
        const cacheKey = `${state.selectedCol}:${sentimentType}`;

        if (state.reportCache[cacheKey]) {
            showReportSubView();
            renderReportStage(state.reportCache[cacheKey]);
            return;
        }

        const meta = SENTIMENT_META[sentimentType] || SENTIMENT_META.negative;
        const startTime = Date.now();
        Progress.start(
            `Clustering ${meta.label} Reviews...`,
            `12% • Filtering ${meta.label.toLowerCase()} sentiment bucket on "${state.selectedCol}"...`,
            12,
            null
        );

        const stages = [
            { atSec: 1,  pct: 28, msg: "Encoding multilingual MiniLM semantic vectors (float16)..." },
            { atSec: 4,  pct: 48, msg: "Sampling diverse review centroids via MiniBatchKMeans..." },
            { atSec: 8,  pct: 68, msg: "Running UMAP manifold reduction & dual HDBSCAN clustering..." },
            { atSec: 13, pct: 82, msg: "Computing full-cluster c-TF-IDF phrase weights..." },
            { atSec: 19, pct: 91, msg: "Finalizing semantic boundaries & medoid samples..." }
        ];

        const stageTicker = setInterval(() => {
            const elapsed = Math.floor((Date.now() - startTime) / 1000);
            let cur = stages[0];
            for (const st of stages) {
                if (elapsed >= st.atSec) cur = st;
            }
            const creep = elapsed > 19 ? Math.min(97, 91 + Math.floor((elapsed - 19) / 4)) : cur.pct;
            const pf = document.getElementById("progress-fill");
            const ps = document.getElementById("progress-status");
            if (pf) pf.style.width = `${creep}%`;
            if (ps) ps.textContent = `${creep}% • ${cur.msg} (${elapsed}s)`;
        }, 700);

        try {
            const res = await apiCall("/api/sentiment-iq/insights", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    upload_id: state.uploadId,
                    column: state.selectedCol,
                    sentiment_type: sentimentType
                })
            });
            clearInterval(stageTicker);
            Progress.complete("Semantic Clusters Ready!", "100% • Grouping complete");
            state.reportCache[cacheKey] = res;
            if (!state.savedKeys.has(cacheKey)) {
                state.isSaved = false;
            }
            updateHeaderBadges();
            showReportSubView();
            renderReportStage(res);
        } catch (err) {
            clearInterval(stageTicker);
            Progress.hide();
            showToast(err.message || "Sentiment analysis failed for this column.", "error");
        }
    }

    const CLUSTER_PALETTE = ["#4f46e5", "#ef4444", "#10b981", "#f59e0b", "#06b6d4", "#8b5cf6", "#94a3b8"];

    function getAllExplorerGroups(res) {
        const groups = (res.clusters || []).map((c, idx) => ({
            key: c.cluster_id,
            rawId: c.raw_id,
            title: c.title || `Cluster #${idx + 1}`,
            size: c.size || 0,
            percentage: c.percentage || 0,
            insight: c.insight || "",
            topWords: c.top_words || [],
            samples: c.sample_reviews || [],
            color: CLUSTER_PALETTE[idx % (CLUSTER_PALETTE.length - 1)]
        }));
        const other = res.other || { size: 0, percentage: 0 };
        if (other.size > 0) {
            groups.push({
                key: "Unclustered",
                rawId: -1,
                title: "Other / Mixed Feedback",
                size: other.size,
                percentage: other.percentage,
                insight: "Diverse or multi-topic comments outside dense semantic cluster boundaries.",
                topWords: other.top_words || [],
                samples: other.sample_reviews || [],
                color: "#94a3b8"
            });
        }
        return groups;
    }

    function openClusterExplorerModal(initialKey = null) {
        const cacheKey = `${state.selectedCol}:${state.activeSentiment}`;
        const res = state.reportCache[cacheKey];
        if (!res) return;

        const groups = getAllExplorerGroups(res);
        if (!groups.length) return;

        let activeKey = initialKey && groups.some(g => g.key === initialKey) ? initialKey : groups[0].key;
        const modal = document.getElementById("sent-cluster-explorer-modal");
        const togglesBar = document.getElementById("sent-ce-group-toggles");
        const rightPane = document.getElementById("sent-ce-right-pane");
        const meta = SENTIMENT_META[state.activeSentiment] || SENTIMENT_META.negative;

        document.getElementById("sent-ce-modal-title").textContent = `${meta.reportTitle} — Interactive Cluster Map (${state.selectedCol})`;

        const renderExplorerState = () => {
            const activeGroup = groups.find(g => g.key === activeKey) || groups[0];

            // 1. Render Group Toggle Pills
            togglesBar.innerHTML = groups.map(g => `
                <button type="button" class="fm-toggle-btn ${g.key === activeGroup.key ? "active" : ""}" data-ce-key="${esc(g.key)}" style="padding: 0.42rem 0.95rem; font-size: 0.83rem;">
                    ${esc(g.title)} (${g.percentage}%)
                </button>
            `).join("");

            togglesBar.querySelectorAll("[data-ce-key]").forEach(btn => {
                btn.onclick = () => {
                    activeKey = btn.dataset.ceKey;
                    renderExplorerState();
                };
            });

            // 2. Render Right Pane dynamically for active cluster group
            const wordsHtml = (activeGroup.topWords || []).length
                ? activeGroup.topWords.map((w, i) => `
                    <div style="display:flex; justify-content:space-between; align-items:center; padding:0.45rem 0.75rem; background:#ffffff; border:1px solid var(--border); border-radius:8px; font-size:0.84rem;">
                        <span><strong style="color:var(--text-muted); margin-right:6px;">#${i + 1}</strong> <strong>${esc(w.word)}</strong></span>
                        <span style="background:#eef2ff; color:var(--accent); font-weight:700; padding:2px 8px; border-radius:10px; font-size:0.78rem;">${w.count.toLocaleString()} mentions</span>
                    </div>
                `).join("")
                : `<div style="color:var(--text-muted); font-size:0.84rem;">No distinctive c-TF-IDF terms extracted.</div>`;

            const samplesHtml = (activeGroup.samples || []).map(rev =>
                `<div class="sent-sample-quote">"${esc(rev)}"</div>`
            ).join("");

            rightPane.innerHTML = `
                <div style="background:#ffffff; border:1px solid var(--border); border-left:4px solid ${activeGroup.color}; border-radius:10px; padding:1rem 1.15rem;">
                    <div style="display:flex; justify-content:space-between; align-items:center; gap:0.5rem; margin-bottom:0.35rem;">
                        <h4 style="margin:0; font-size:1.05rem; color:var(--text-main);">${esc(activeGroup.title)}</h4>
                        <span style="background:#eef2ff; color:var(--accent); font-weight:800; padding:3px 10px; border-radius:12px; font-size:0.82rem;">${activeGroup.percentage}% (${activeGroup.size.toLocaleString()})</span>
                    </div>
                    <p style="margin:0; font-size:0.85rem; color:var(--text-muted); line-height:1.45;">${esc(activeGroup.insight)}</p>
                </div>

                <div>
                    <div style="font-size:0.78rem; font-weight:700; color:var(--text-muted); text-transform:uppercase; margin-bottom:0.5rem;">Top Words &amp; Counts in This Group (c-TF-IDF)</div>
                    <div style="display:flex; flex-direction:column; gap:0.4rem;">${wordsHtml}</div>
                </div>

                <div>
                    <div style="font-size:0.78rem; font-weight:700; color:var(--text-muted); text-transform:uppercase; margin-bottom:0.5rem;">Representative Medoid Reviews</div>
                    <div style="display:flex; flex-direction:column; gap:0.45rem;">${samplesHtml}</div>
                </div>
            `;

            // 3. Render Interactive 2D UMAP Cluster Scatter Plot
            const pts = res.scatter_points || [];
            if (pts.length > 0) {
                const datasets = groups.map(g => {
                    const isSelected = g.key === activeGroup.key;
                    const groupPts = pts.filter(p => p.cluster === g.rawId).map(p => ({ x: p.x, y: p.y }));
                    return {
                        label: `${g.title} (${g.percentage}%)`,
                        groupKey: g.key,
                        data: groupPts,
                        backgroundColor: isSelected ? g.color : (g.color + "33"),
                        borderColor: isSelected ? "#0f172a" : "transparent",
                        borderWidth: isSelected ? 1.5 : 0,
                        pointRadius: isSelected ? 6 : 3.5,
                        pointHoverRadius: 7
                    };
                });

                Charts.render("sent-ce-scatter-canvas", {
                    type: "scatter",
                    data: { datasets },
                    options: {
                        animation: false,
                        responsive: true,
                        maintainAspectRatio: false,
                        onHover: (evt, els) => {
                            if (evt?.native?.target) evt.native.target.style.cursor = els.length ? "pointer" : "default";
                        },
                        onClick: (evt, els) => {
                            if (!els.length) return;
                            const ds = datasets[els[0].datasetIndex];
                            if (ds?.groupKey) {
                                activeKey = ds.groupKey;
                                renderExplorerState();
                            }
                        },
                        plugins: {
                            legend: { position: "bottom", labels: { boxWidth: 11, font: { size: 11.5 } } },
                            tooltip: {
                                callbacks: {
                                    label: (ctx) => ` ${ctx.dataset.label} — Click to inspect group`
                                }
                            }
                        },
                        scales: {
                            x: { title: { display: true, text: "UMAP Dimension 1" }, grid: { color: "#f1f5f9" } },
                            y: { title: { display: true, text: "UMAP Dimension 2" }, grid: { color: "#f1f5f9" } }
                        }
                    }
                }, state.chartInstances);
            } else {
                // Fallback bubble/bar chart when sample size < 25
                Charts.render("sent-ce-scatter-canvas", {
                    type: "bar",
                    data: {
                        labels: groups.map(g => g.title),
                        datasets: [{
                            label: "Review Share (%)",
                            data: groups.map(g => g.percentage),
                            backgroundColor: groups.map(g => g.key === activeGroup.key ? g.color : g.color + "55"),
                            borderRadius: 6
                        }]
                    },
                    options: {
                        responsive: true,
                        maintainAspectRatio: false,
                        onClick: (evt, els) => {
                            if (els.length && groups[els[0].index]) {
                                activeKey = groups[els[0].index].key;
                                renderExplorerState();
                            }
                        },
                        plugins: { legend: { display: false } },
                        scales: { y: { beginAtZero: true, max: 100 } }
                    }
                }, state.chartInstances);
            }
        };

        renderExplorerState();
        modal?.classList.remove("hidden");
    }

    function renderReportStage(res) {
        const meta = SENTIMENT_META[state.activeSentiment] || SENTIMENT_META.negative;
        const badgeEl = document.getElementById("sent-rep-type-badge");
        const countEl = document.getElementById("sent-rep-matched-count");
        const colEl = document.getElementById("sent-rep-col-name");

        if (badgeEl) {
            badgeEl.textContent = meta.reportTitle;
            badgeEl.style.background = meta.bg;
            badgeEl.style.color = meta.text;
        }
        if (countEl) countEl.textContent = `${(res.matched_count || 0).toLocaleString()} ${meta.label} Reviews Clustered`;
        if (colEl) colEl.textContent = `Column: ${state.selectedCol}`;

        // Render Cluster Cards (Clicking any card opens the Interactive Cluster Explorer Pop-up)
        const grid = document.getElementById("sent-themes-grid");
        if (grid) {
            const clusters = res.clusters || [];
            const cardsHtml = clusters.map((c, idx) => {
                const topPills = (c.top_words || []).slice(0, 4).map(w =>
                    `<span class="sent-kw-pill" style="background:#f1f5f9; color:var(--text-main);">${esc(w.word)} <b>(${w.count})</b></span>`
                ).join("");

                return `
                    <div class="sent-theme-card" data-cluster-key="${esc(c.cluster_id)}" style="border-top: 3px solid ${meta.color}; cursor: pointer;" title="Click to open Interactive Cluster Explorer">
                        <div>
                            <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 0.75rem; margin-bottom: 0.6rem;">
                                <div>
                                    <span style="font-size: 0.72rem; font-weight: 700; color: var(--text-muted); text-transform: uppercase;">Cluster Group #${idx + 1}</span>
                                    <h4 style="font-size: 1.02rem; font-weight: 700; color: var(--text-main); margin: 0.15rem 0 0;">${esc(c.title || c.cluster_id)}</h4>
                                </div>
                                <div style="text-align: right; flex-shrink: 0;">
                                    <span style="display: inline-block; background: ${meta.bg}; color: ${meta.text}; font-weight: 800; font-size: 0.88rem; padding: 3px 10px; border-radius: 12px;">${c.percentage}%</span>
                                    <div style="font-size: 0.75rem; color: var(--text-muted); margin-top: 2px;">${(c.size || 0).toLocaleString()} reviews</div>
                                </div>
                            </div>
                            <p style="font-size: 0.86rem; color: var(--text-muted); line-height: 1.45; margin-bottom: 0.75rem;">${esc(c.insight || "")}</p>
                        </div>
                        <div>
                            <div class="sent-kw-wrap" style="margin-bottom: 0.65rem;">${topPills}</div>
                            <div style="font-size: 0.78rem; font-weight: 700; color: var(--accent);">Click to inspect cluster map &amp; word counts &rarr;</div>
                        </div>
                    </div>
                `;
            }).join("");

            const other = res.other || { size: 0, percentage: 0 };
            const otherCardHtml = other.size > 0 ? `
                <div class="sent-theme-card sent-other-card" data-cluster-key="Unclustered" style="cursor: pointer;" title="Click to inspect Unclustered bucket">
                    <div>
                        <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 0.75rem; margin-bottom: 0.6rem;">
                            <div>
                                <span style="font-size: 0.72rem; font-weight: 700; color: var(--text-muted); text-transform: uppercase;">Unclustered Bucket</span>
                                <h4 style="font-size: 1.02rem; font-weight: 700; color: var(--text-main); margin: 0.15rem 0 0;">Other / Mixed Feedback</h4>
                            </div>
                            <div style="text-align: right; flex-shrink: 0;">
                                <span style="display: inline-block; background: #e2e8f0; color: #334155; font-weight: 800; font-size: 0.88rem; padding: 3px 10px; border-radius: 12px;">${other.percentage}%</span>
                                <div style="font-size: 0.75rem; color: var(--text-muted); margin-top: 2px;">${other.size.toLocaleString()} reviews</div>
                            </div>
                        </div>
                        <p style="font-size: 0.85rem; color: var(--text-muted); line-height: 1.45; margin-bottom: 0.75rem;">Diverse, one-off comments outside dense semantic clusters—kept separate to prevent distorted percentages.</p>
                    </div>
                    <div style="font-size: 0.78rem; font-weight: 700; color: var(--accent);">Click to inspect unclustered words &rarr;</div>
                </div>
            ` : "";

            const totalCards = clusters.length + (other.size > 0 ? 1 : 0);
            grid.classList.toggle("is-carousel", totalCards > 4);
            grid.innerHTML = cardsHtml + otherCardHtml;
            grid.querySelectorAll("[data-cluster-key]").forEach(card => {
                card.addEventListener("click", () => openClusterExplorerModal(card.dataset.clusterKey));
            });
        }

        // Orion AI Advice Panel: ONLY shown if user already requested Orion for this report
        const adviceCard = document.getElementById("sent-orion-advice-card");
        const orionBtn = document.getElementById("btn-sent-ask-orion");
        if (res.insights) {
            adviceCard?.classList.remove("hidden");
            document.getElementById("sent-exec-summary").textContent = res.insights.executive_summary || "";
            document.getElementById("sent-action-advice").textContent = res.insights.actionable_advice || "";
            if (orionBtn) {
                orionBtn.disabled = true;
                orionBtn.textContent = "Orion Insights Ready";
            }
        } else {
            adviceCard?.classList.add("hidden");
            if (orionBtn) {
                orionBtn.disabled = false;
                orionBtn.textContent = "Generate Orion Insights";
            }
        }
    }

    async function triggerOrionVocAdvice() {
        if (!state.uploadId || !state.selectedCol) return;
        const btn = document.getElementById("btn-sent-ask-orion");
        if (btn) { btn.disabled = true; btn.textContent = "Analyzing with Orion..."; }
        try {
            const res = await apiCall("/api/sentiment-iq/orion-advice", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    upload_id: state.uploadId,
                    column: state.selectedCol,
                    sentiment_type: state.activeSentiment
                })
            });
            const cacheKey = `${state.selectedCol}:${state.activeSentiment}`;
            state.reportCache[cacheKey] = res;
            state.isSaved = false;
            updateHeaderBadges();
            renderReportStage(res);
            showToast("Orion VoC insights generated", "success");
        } catch (err) {
            if (btn) { btn.disabled = false; btn.textContent = "Generate Orion Insights"; }
            showToast(err.message || "Orion failed to generate insights", "error");
        }
    }

    // =========================================================================
    // 4. SAVE, DISCARD & ENTRYPOINT
    // =========================================================================
    async function saveSentimentSession() {
        if (!state.uploadId) return;
        const saveRoomBtn = document.getElementById("btn-sent-save-room");
        const saveLobbyBtn = document.getElementById("btn-sent-save-lobby");
        if (saveRoomBtn) saveRoomBtn.textContent = "Saving...";
        if (saveLobbyBtn) saveLobbyBtn.textContent = "Saving...";

        try {
            Object.keys(state.reportCache).forEach(k => state.savedKeys.add(k));
            state.savedKeys.add(`${state.selectedCol}:${state.activeSentiment}`);

            await apiCall(`/api/uploads/${state.uploadId}/save-sentiment`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    session_meta: {
                        selectedCol: state.selectedCol,
                        activeSentiment: state.activeSentiment,
                        savedKeys: Array.from(state.savedKeys)
                    }
                })
            });
            state.isSaved = true;
            updateHeaderBadges();
            showToast("Saved", "success");
        } catch (err) {
            showToast(err.message || "Failed to save session", "error");
            updateHeaderBadges();
        }
    }

    async function discardSentimentSession() {
        if (!state.uploadId) return;
        try {
            await apiCall(`/api/uploads/${state.uploadId}/discard?feature=sentiment`, { method: "POST" });
        } catch (e) {}
        clearSentimentMemory();
        exitToSentimentLobby();
        showToast("Session Discarded", "info");
    }

    function clearSentimentMemory() {
        Charts.destroyAll(state.chartInstances);
        state.uploadId = null;
        state.columnsProfile = {};
        state.sentimentCols = [];
        state.selectedCol = "";
        state.reportCache = {};
        state.savedKeys.clear();
        state.isSaved = false;
        Bulb.clear();
        syncLobbyState();
    }

    function triggerCloseSentimentFlow() {
        if (!state.uploadId) return;
        if (state.isSaved) {
            clearSentimentMemory();
            exitToSentimentLobby();
            return;
        }
        const modal = document.getElementById("discard-session-modal");
        const msg = document.getElementById("discard-modal-msg");
        if (msg) {
            msg.textContent = "You have an unsaved SentimentIQ session. Discarding will clear cached theme reports for this dataset (your raw file remains safe in File Manager).";
        }
        modal?.classList.remove("hidden");

        document.getElementById("btn-modal-save").onclick = async () => {
            modal?.classList.add("hidden");
            await saveSentimentSession();
            exitToSentimentLobby();
        };
        document.getElementById("btn-modal-discard").onclick = async () => {
            modal?.classList.add("hidden");
            await discardSentimentSession();
        };
        document.getElementById("btn-modal-cancel-discard").onclick = () => modal?.classList.add("hidden");}

    async function openDataset(uploadId, meta = {}) {
        const ramHit = window.AppCore.RamCache?.[uploadId];
        const hasRamCols = Boolean(ramHit && ramHit.columns && Object.keys(ramHit.columns).length);
        const needsBackendWork = !meta.is_cached && !hasRamCols;

        if (needsBackendWork) {
            Progress.start(
                "Preparing SentimentIQ...",
                `20% • Analyzing text columns in ${meta.filename || "dataset"}...`,
                20,
                "Computing VADER sentiment distribution..."
            );
        }

        try {
            const initRes = await apiCall(`/api/uploads/${uploadId}/sentiment-init?skip_profile=${hasRamCols ? "true" : "false"}`);
            if (needsBackendWork) Progress.hide();

            const colsObj = hasRamCols ? ramHit.columns : (initRes.columns || {});
            const savedSentCols = hasRamCols ? ramHit.sentimentCols : initRes.sentiment_columns;

            if (!hasRamCols && Object.keys(colsObj).length) {
                window.AppCore.RamCache = window.AppCore.RamCache || {};
                window.AppCore.RamCache[uploadId] = {
                    columns: colsObj,
                    sentimentCols: savedSentCols || null,
                    isCleaned: Boolean(meta.is_cleaned)
                };
            }

            const allFreeText = Object.keys(colsObj).filter(c => !colsObj[c].is_constant && !isUnnamedCol(c) && colsObj[c].column_type === "free_text");

            if (!allFreeText.length) {
                showToast("No free-text review columns detected in this dataset.", "error");
                return;
            }

            // Use user-selected review columns from Data Profiler if available, else smart-filter
            let usableCols = [];
            if (Array.isArray(savedSentCols) && savedSentCols.length) {
                usableCols = savedSentCols.filter(c => allFreeText.includes(c));
            }
            if (!usableCols.length) {
                const reviewNameRe = /(review|feedback|comment|opinion|testimonial|experience|remark|complaint|description|summary|title|text|body|message|note)/i;
                const nonReviewRe = /(url|link|href|id|key|code|price|cost|amount|category|categories|tag|address|street|zip|pin|phone|email|date|time)/i;
                const smart = allFreeText.filter(c => reviewNameRe.test(c) && !nonReviewRe.test(c));
                usableCols = smart.length ? smart : allFreeText;
            }

            const savedMeta = initRes.saved_session;

            Charts.destroyAll(state.chartInstances);
            state.uploadId = uploadId;
            state.filename = meta.filename || initRes.filename || "dataset.csv";
            state.isCleaned = Boolean(meta.is_cleaned);
            state.columnsProfile = colsObj;
            state.sentimentCols = usableCols;
            state.selectedCol = (savedMeta?.selectedCol && usableCols.includes(savedMeta.selectedCol))
                ? savedMeta.selectedCol
                : usableCols[0];
            const restoredKeys = new Set(Array.isArray(savedMeta?.savedKeys) ? savedMeta.savedKeys : []);
            if (savedMeta?.selectedCol && savedMeta?.activeSentiment) {
                restoredKeys.add(`${savedMeta.selectedCol}:${savedMeta.activeSentiment}`);
            }

            state.leftTab = "snapshot";
            state.reportCache = {};
            state.savedKeys = restoredKeys;
            state.isSaved = Boolean(meta.has_sentiment || savedMeta);
            state.screen = "overview";

            Bulb.init(state.uploadId, () => {
                state.isSaved = false;
                updateHeaderBadges();
            });
            enterSentimentRoom();
        } catch (err) {
            Progress.hide();
            showToast(err.message || "Failed to load SentimentIQ", "error");
        }
    }

    document.addEventListener("DOMContentLoaded", () => {
        document.getElementById("sent-nav-files-zone")?.addEventListener("click", (e) => {
            if (state.uploadId && state.sentimentCols.length && !state.isSaved) {
                e.stopImmediatePropagation();
                e.preventDefault();
                showToast("Active session in progress. Close or save it first.", "error");
                return;
            }
            window.switchAppView?.("fileManager");
        });

        document.getElementById("sent-col-select")?.addEventListener("change", (e) => {
            state.selectedCol = e.target.value;
            state.isSaved = Array.from(state.savedKeys).some(k => k.startsWith(`${state.selectedCol}:`));
            updateHeaderBadges();
            Bulb.setSection(`SentimentIQ • ${state.selectedCol}`);
            renderOverviewStage();
        });

        document.getElementById("btn-sent-tab-snapshot")?.addEventListener("click", () => {
            state.leftTab = "snapshot";
            document.getElementById("btn-sent-tab-snapshot")?.classList.add("active");
            document.getElementById("btn-sent-tab-keywords")?.classList.remove("active");
            renderOverviewStage(true);
        });
        document.getElementById("btn-sent-tab-keywords")?.addEventListener("click", () => {
            state.leftTab = "keywords";
            document.getElementById("btn-sent-tab-keywords")?.classList.add("active");
            document.getElementById("btn-sent-tab-snapshot")?.classList.remove("active");
            renderOverviewStage(true);
        });

        document.querySelectorAll("[data-sent-drill]").forEach(btn => {
            btn.addEventListener("click", () => drillIntoSentiment(btn.dataset.sentDrill));
        });

        document.getElementById("btn-sent-back-overview")?.addEventListener("click", showOverviewSubView);
        document.getElementById("btn-sent-open-cluster-modal")?.addEventListener("click", () => openClusterExplorerModal());
        document.getElementById("btn-close-sent-ce-modal")?.addEventListener("click", () => {
            document.getElementById("sent-cluster-explorer-modal")?.classList.add("hidden");
        });
        document.getElementById("btn-sent-ask-orion")?.addEventListener("click", triggerOrionVocAdvice);
        const syncSentAdviceBtnState = () => {
            const btn = document.getElementById("btn-sent-add-advice-note");
            const advice = document.getElementById("sent-action-advice")?.textContent?.trim() || "";
            if (!btn || !advice) return;
            const ctx = `${SENTIMENT_META[state.activeSentiment]?.reportTitle || "Sentiment"} (${state.selectedCol})`;
            const added = Bulb.hasNoteForContext(ctx, advice);
            btn.disabled = added;
            btn.textContent = added ? "Added to Notes ✓" : "Add to Notes";
        };
        document.addEventListener("bulb:updated", syncSentAdviceBtnState);

        document.getElementById("btn-sent-add-advice-note")?.addEventListener("click", () => {
            const advice = document.getElementById("sent-action-advice")?.textContent?.trim() || "";
            const ctx = `${SENTIMENT_META[state.activeSentiment]?.reportTitle || "Sentiment"} (${state.selectedCol})`;
            if (advice && Bulb.hasNoteForContext(ctx, advice)) {
                syncSentAdviceBtnState();
                return;
            }
            Bulb.openForFeature(ctx);
            const inp = document.getElementById("bulb-note-input");
            if (inp && advice) inp.value = advice;
        });

        document.getElementById("btn-sent-resume")?.addEventListener("click", enterSentimentRoom);
        document.getElementById("btn-sent-save-lobby")?.addEventListener("click", saveSentimentSession);
        document.getElementById("btn-sent-save-room")?.addEventListener("click", saveSentimentSession);
        document.getElementById("btn-sent-discard-lobby")?.addEventListener("click", triggerCloseSentimentFlow);
        document.getElementById("btn-sent-close-room")?.addEventListener("click", triggerCloseSentimentFlow);
    });

    return {
        openDataset,
        syncLobbyState,
        saveSession: saveSentimentSession,
        discardSession: discardSentimentSession,
        hasUnsavedSession: () => Boolean(state.uploadId && state.sentimentCols.length && !state.isSaved),
        getActiveUploadId: () => state.uploadId
    };
})();
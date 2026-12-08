window.ChartRenderer = (function () {
    "use strict";

    const { esc, isUnnamedCol, fmtNum, truncateLabel, triggerDownload } = window.AppCore;

    function compactBinLabel(lbl) {
        const str = String(lbl).trim();
        const parts = str.split(" - ");
        if (parts.length !== 2) return str;
        const a = parseFloat(parts[0]);
        const b = parseFloat(parts[1]);
        if (isNaN(a) || isNaN(b)) return str;
        const fmt = (v) => {
            if (Math.abs(v) >= 1000) return (v / 1000).toFixed(1).replace(/\.0$/, "") + "k";
            if (Math.abs(b - a) >= 10) return Math.round(v).toString();
            return Number(v.toFixed(1)).toString();
        };
        return `${fmt(a)}–${fmt(b)}`;
    }

    // 1. Overview Data Types Donut Config
    function buildDtypeDonutConfig(dLabels, dVals, onSliceClick) {
        return {
            type: "doughnut",
            data: {
                labels: dLabels,
                datasets: [{
                    data: dVals,
                    backgroundColor: ["#4f46e5", "#10b981", "#f59e0b", "#06b6d4", "#ec4899"],
                    borderWidth: 0
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                onHover: (evt, els) => {
                    if (evt?.native?.target) evt.native.target.style.cursor = els.length ? "pointer" : "default";
                },
                onClick: (evt, els) => {
                    if (els.length && typeof onSliceClick === "function") {
                        onSliceClick(dLabels[els[0].index]);
                    }
                },
                plugins: { legend: { position: "right" } }
            }
        };
    }

    // 2. Overview Missing Values Bar Config
    function buildMissingBarConfig(displayPairs, onOtherClick) {
        const minSlots = 12;
        const padCount = Math.max(0, minSlots - displayPairs.length);
        const paddedLabels = [...displayPairs.map(p => p.label), ...Array(padCount).fill("")];
        const paddedData = [...displayPairs.map(p => p.val), ...Array(padCount).fill(null)];
        const paddedColors = [...displayPairs.map(p => p.isOther ? "#6366f1" : "#ef4444"), ...Array(padCount).fill("transparent")];

        return {
            type: "bar",
            data: {
                labels: paddedLabels,
                datasets: [{
                    label: "Missing Cells",
                    data: paddedData,
                    backgroundColor: paddedColors,
                    borderRadius: 5,
                    minBarLength: 6,
                    maxBarThickness: 58
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: { mode: "index", intersect: false },
                onHover: (evt, els) => {
                    const target = evt?.native?.target;
                    if (!target) return;
                    const idx = els[0]?.index;
                    target.style.cursor = (idx !== undefined && displayPairs[idx]?.isOther) ? "pointer" : "default";
                },
                onClick: (evt, els) => {
                    if (!els.length) return;
                    const idx = els[0].index;
                    if (displayPairs[idx]?.isOther && typeof onOtherClick === "function") {
                        onOtherClick();
                    }
                },
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        filter: (item) => item.dataIndex < displayPairs.length,
                        callbacks: {
                            title: (items) => {
                                const p = displayPairs[items[0]?.dataIndex];
                                if (!p) return "";
                                return p.isOther ? `Other (${p.otherCount} remaining columns)` : (p.label || "");
                            },
                            label: (item) => {
                                const p = displayPairs[item.dataIndex];
                                if (!p) return null;
                                if (p.isOther) return `Combined Missing Cells: ${p.val.toLocaleString()} (Click to view columns)`;
                                return `Missing Cells: ${p.val.toLocaleString()} (${p.pct}% Nulls)`;
                            }
                        }
                    }
                },
                scales: {
                    x: { ticks: { autoSkip: false, maxRotation: 30, minRotation: 0, font: { size: 11 } }, grid: { display: false } },
                    y: { beginAtZero: true }
                }
            }
        };
    }

    // 3. Reusable Correlation Heatmap HTML Matrix Renderer (Used by Profiler & Workspace)
    function renderHeatmapTable(container, hm) {
        if (!container) return;
        if (!hm || !hm.columns || hm.columns.length < 2) {
            container.innerHTML = `<div style="padding: 2rem; text-align: center; color: var(--text-muted);">Not enough numeric/boolean columns to compute correlation matrix.</div>`;
            return;
        }

        const validIndices = hm.columns.map((c, i) => isUnnamedCol(c) ? -1 : i).filter(i => i !== -1);
        const cols = validIndices.map(i => hm.columns[i]);
        const matrix = validIndices.map(r => validIndices.map(c => hm.matrix[r][c]));

        let html = `<table style="width: 100%; border-collapse: collapse; font-size: 0.8rem; text-align: center;"><thead><tr><th style="padding: 6px; text-align: left; border-bottom: 1px solid var(--border);">Feature</th>`;
        cols.forEach(c => {
            html += `<th style="padding: 6px; border-bottom: 1px solid var(--border); max-width: 90px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${esc(c)}">${esc(c)}</th>`;
        });
        html += `</tr></thead><tbody>`;

        matrix.forEach((row, i) => {
            html += `<tr><td style="padding: 6px; text-align: left; font-weight: 600; border-right: 1px solid var(--border); white-space: nowrap;">${esc(cols[i])}</td>`;
            row.forEach(val => {
                const abs = Math.abs(val);
                const bg = val >= 0 ? `rgba(79, 70, 229, ${abs * 0.75})` : `rgba(239, 68, 68, ${abs * 0.75})`;
                const textColor = abs > 0.55 ? "#ffffff" : "var(--text-main)";
                html += `<td style="padding: 8px 4px; background: ${bg}; color: ${textColor}; font-weight: 600; border: 1px solid rgba(255,255,255,0.4);">${val.toFixed(2)}</td>`;
            });
            html += `</tr>`;
        });
        html += `</tbody></table>`;
        container.innerHTML = html;
    }

    // 4. Feature Chart Card DOM Builder
    function createFeatureCardDOM(col, info, safeId, onModeSwitch, onAddNote) {
        const colType = info.column_type;
        const card = document.createElement("div");
        card.className = "chart-card";
        card.id = `card-${safeId}`;

        let metaHtml = `Nulls: <b>${info.null_pct}%</b> • Unique: <b>${info.nunique}</b>`;
        if (colType === "numeric" && info.describe) {
            metaHtml = `Mean: <b>${fmtNum(info.describe.mean)}</b> • Median: <b>${fmtNum(info.describe["50%"])}</b> • Std: <b>${fmtNum(info.describe.std)}</b> • IQR: <b>${fmtNum(info.describe.iqr ?? info.iqr)}</b> • Outliers: <b>${info.outlier_pct ?? 0}%</b>`;
        } else if (colType === "datetime") {
            metaHtml = `Range: <b>${info.min_date || "—"}</b> to <b>${info.max_date || "—"}</b> (${info.range_days ?? 0} days)`;
        } else if (colType === "free_text" && info.sentiment_distribution) {
            const s = info.sentiment_distribution;
            metaHtml = `Overall Sentiment — Positive: <b style="color:#10b981">${s.positive_pct}%</b> • Neutral: <b>${s.neutral_pct}%</b> • Negative: <b style="color:#ef4444">${s.negative_pct}%</b>`;
        }

        const badgeHtml = info.finding_badge ? `<span class="finding-badge" style="margin-left: 0.5rem;">${info.finding_badge}</span>` : "";

        const numericToggleHtml = colType === "numeric" ? `
            <div class="fm-toggle-group" style="padding: 2px;">
                <button type="button" class="fm-toggle-btn active" id="btn-hist-${safeId}" style="padding: 0.25rem 0.65rem; font-size: 0.76rem;">Histogram</button>
                <button type="button" class="fm-toggle-btn" id="btn-box-${safeId}" style="padding: 0.25rem 0.65rem; font-size: 0.76rem;">Boxplot</button>
            </div>
        ` : "";

        const textSentimentToggleHtml = colType === "free_text" ? `
            <div class="fm-toggle-group" id="txt-toggle-${safeId}" style="padding: 2px;">
                <button type="button" class="fm-toggle-btn active" data-smode="negative" style="padding: 0.25rem 0.6rem; font-size: 0.75rem; color:#ef4444;">🔴 Negative Drivers</button>
                <button type="button" class="fm-toggle-btn" data-smode="positive" style="padding: 0.25rem 0.6rem; font-size: 0.75rem; color:#10b981;">🟢 Positive Drivers</button>
                <button type="button" class="fm-toggle-btn" data-smode="neutral" style="padding: 0.25rem 0.6rem; font-size: 0.75rem;">⚪ Neutral</button>
                <button type="button" class="fm-toggle-btn" data-smode="all" style="padding: 0.25rem 0.6rem; font-size: 0.75rem;">All Words</button>
            </div>
        ` : "";

        card.innerHTML = `
            <div class="chart-card-header" style="flex-wrap: wrap; gap: 0.5rem;">
                <div style="flex: 1; min-width: 180px;">
                    <div class="chart-card-title">${esc(col)} ${badgeHtml}</div>
                    <div class="chart-card-meta" style="margin-top: 0.25rem;">${metaHtml}</div>
                </div>
                <div style="display: flex; align-items: center; gap: 0.4rem; flex-wrap: wrap;">
                    ${numericToggleHtml}
                    ${textSentimentToggleHtml}
                    <div class="action-dropdown">
                        <button class="btn-icon" id="menu-btn-${safeId}" title="Chart Actions" style="border: 1px solid var(--border); padding: 0.25rem 0.5rem; font-weight: 700;">⋮</button>
                        <div class="chart-action-menu" id="menu-drop-${safeId}">
                            <div class="chart-action-item" id="dl-png-${safeId}">
                                <svg width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M7 10l5 5m0 0l5-5m-5 5V4"/></svg>
                                <span>Export Chart PNG</span>
                            </div>
                            <div class="chart-action-item" id="add-ins-${safeId}">
                                <svg width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 18h.01M8 21h8a2 2 0 002-2v-1a5 5 0 00-10 0v1a2 2 0 002 2zM12 3a6 6 0 00-4 10.5V15a1 1 0 001 1h6a1 1 0 001-1v-1.5A6 6 0 0012 3z"/></svg>
                                <span>Add Note to Bulb</span>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
            <div id="wrap-${safeId}" style="height: ${colType === "free_text" ? "320px" : "265px"}; position: relative; width: 100%;">
                <canvas id="canvas-${safeId}"></canvas>
            </div>
        `;

        if (colType === "numeric") {
            const histBtn = card.querySelector(`#btn-hist-${safeId}`);
            const boxBtn = card.querySelector(`#btn-box-${safeId}`);
            histBtn.onclick = () => {
                histBtn.classList.add("active");
                boxBtn.classList.remove("active");
                onModeSwitch("hist");
            };
            boxBtn.onclick = () => {
                boxBtn.classList.add("active");
                histBtn.classList.remove("active");
                onModeSwitch("box");
            };
        }

        if (colType === "free_text") {
            const toggleGroup = card.querySelector(`#txt-toggle-${safeId}`);
            toggleGroup?.querySelectorAll("[data-smode]").forEach(btn => {
                btn.onclick = () => {
                    toggleGroup.querySelectorAll("[data-smode]").forEach(b => b.classList.remove("active"));
                    btn.classList.add("active");
                    onModeSwitch(btn.dataset.smode);
                };
            });
        }

        const menuBtn = card.querySelector(`#menu-btn-${safeId}`);
        const menuDrop = card.querySelector(`#menu-drop-${safeId}`);
        menuBtn.onclick = (e) => {
            e.stopPropagation();
            document.querySelectorAll(".chart-action-menu.show").forEach(m => {
                if (m !== menuDrop) m.classList.remove("show");
            });
            const rect = menuBtn.getBoundingClientRect();
            menuDrop.classList.toggle("drop-up", window.innerHeight - rect.bottom < 160);
            menuDrop.classList.toggle("show");
        };

        card.querySelector(`#dl-png-${safeId}`).onclick = () => {
            menuDrop.classList.remove("show");
            const canvas = document.getElementById(`canvas-${safeId}`);
            if (canvas) triggerDownload(canvas.toDataURL("image/png"), `${col}_chart.png`);
        };

        card.querySelector(`#add-ins-${safeId}`).onclick = () => {
            menuDrop.classList.remove("show");
            if (typeof onAddNote === "function") onAddNote(col);
        };

        return card;
    }

    // 5. Feature Chart.js Config Factory (Numeric Hist/Box, Categorical, Boolean, Datetime, Free-Text)
    function buildFeatureChartConfig(col, info, charts, mode, callbacks = {}) {
        const colType = info.column_type;

        if (colType === "numeric") {
            if (mode === "box" && charts.boxplot_charts?.[col]) {
                const b = charts.boxplot_charts[col];
                const hasBoxplotPlugin = Boolean(Chart.registry?.controllers?.get("boxplot"));

                if (hasBoxplotPlugin) {
                    return {
                        type: "boxplot",
                        data: {
                            labels: [col],
                            datasets: [{
                                label: "5-Number Summary",
                                backgroundColor: "rgba(79, 70, 229, 0.18)",
                                borderColor: "#4f46e5",
                                borderWidth: 2,
                                outlierBackgroundColor: "#ef4444",
                                outlierBorderColor: "#b91c1c",
                                outlierRadius: 4,
                                itemRadius: 0,
                                data: [{
                                    min: b.min, q1: b.q1, median: b.median, q3: b.q3, max: b.max,
                                    whiskerMin: Math.max(b.min, b.q1 - 1.5 * (b.q3 - b.q1)),
                                    whiskerMax: Math.min(b.max, b.q3 + 1.5 * (b.q3 - b.q1)),
                                    outliers: b.outliers || []
                                }]
                            }]
                        },
                        options: { indexAxis: "y", responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } }
                    };
                }
                return {
                    type: "bar",
                    data: {
                        labels: ["Min", "Q1 (25%)", "Median (50%)", "Q3 (75%)", "Max"],
                        datasets: [{
                            label: col,
                            data: [b.min, b.q1, b.median, b.q3, b.max],
                            backgroundColor: ["#94a3b8", "#6366f1", "#10b981", "#6366f1", "#ef4444"],
                            borderRadius: 5
                        }]
                    },
                    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } }
                };
            }

            if (charts.numeric_histograms?.[col]) {
                const h = charts.numeric_histograms[col];
                const rawLabels = h.labels || [];
                const rawValues = h.values || [];
                const isDiscreteScale = (info.nunique || 99) <= 12;

                let pairs = rawLabels.map((l, idx) => ({ raw: String(l).trim(), clean: compactBinLabel(l), val: rawValues[idx] }));
                if (isDiscreteScale && pairs.some(p => p.val === 0)) {
                    const nonZero = pairs.filter(p => p.val > 0);
                    if (nonZero.length === info.nunique) {
                        pairs = nonZero.map((p, i) => ({ raw: `${col} Value: ${p.raw || i + 1}`, clean: `${i + 1}`, val: p.val }));
                    } else {
                        pairs = nonZero;
                    }
                } else if (isDiscreteScale) {
                    pairs = pairs.map(p => ({ raw: `${col} Value: ${p.clean}`, clean: `${p.clean}`, val: p.val }));
                }

                const totalCount = pairs.reduce((s, x) => s + x.val, 0) || 1;

                return {
                    type: "bar",
                    data: {
                        labels: pairs.map(p => p.clean),
                        datasets: [{
                            label: "Records",
                            data: pairs.map(p => p.val),
                            backgroundColor: "#4f46e5",
                            borderRadius: 4,
                            minBarLength: 6
                        }]
                    },
                    options: {
                        responsive: true,
                        maintainAspectRatio: false,
                        interaction: { mode: "index", intersect: false },
                        onHover: (evt, els) => {
                            if (!evt?.native?.target) return;
                            evt.native.target.style.cursor = (!isDiscreteScale && els.length) ? "pointer" : "default";
                        },
                        onClick: (evt, els) => {
                            if (isDiscreteScale || !els.length) return;
                            const rawLabel = pairs[els[0].index]?.raw || "";
                            if (!rawLabel.includes(" - ")) return;
                            const parts = rawLabel.split(" - ");
                            const minVal = parseFloat(parts[0]);
                            const maxVal = parseFloat(parts[1]);
                            if (!isNaN(minVal) && !isNaN(maxVal) && typeof callbacks.onNumericBinClick === "function") {
                                callbacks.onNumericBinClick(col, minVal, maxVal);
                            }
                        },
                        plugins: {
                            legend: { display: false },
                            tooltip: {
                                callbacks: {
                                    title: (items) => pairs[items[0]?.dataIndex]?.raw || items[0]?.label,
                                    label: (item) => {
                                        const v = item.raw || 0;
                                        const pct = ((v / totalCount) * 100).toFixed(1);
                                        return `Records: ${v.toLocaleString()} (${pct}% of valid data)`;
                                    }
                                }
                            }
                        },
                        scales: {
                            x: { ticks: { autoSkip: false, maxRotation: 30, minRotation: 0, font: { size: 10.5 } }, grid: { display: false } },
                            y: { beginAtZero: true }
                        }
                    }
                };
            }
        } else if (colType === "categorical" && charts.categorical_charts?.[col]) {
            const c = charts.categorical_charts[col];
            const isPie = c.type === "pie";
            const fullLabels = c.labels || [];
            const shortLabels = fullLabels.map(l => truncateLabel(l, 13));
            const barColors = fullLabels.map(l => l === "Other" ? "#6366f1" : "#10b981");
            const totalCat = (c.values || []).reduce((s, x) => s + x, 0) || 1;
            const shownTopCount = fullLabels.filter(l => l !== "Other").length;

            return {
                type: isPie ? "doughnut" : "bar",
                data: {
                    labels: isPie ? fullLabels : shortLabels,
                    datasets: [{
                        label: "Count",
                        data: c.values,
                        backgroundColor: isPie
                            ? ["#4f46e5", "#10b981", "#f59e0b", "#06b6d4", "#ec4899", "#8b5cf6", "#14b8a6", "#f43f5e", "#64748b"]
                            : barColors,
                        borderRadius: isPie ? 0 : 5,
                        minBarLength: isPie ? 0 : 6,
                        ...(isPie ? {} : { maxBarThickness: 58 })
                    }]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    interaction: isPie ? { mode: "nearest", intersect: true } : { mode: "index", intersect: false },
                    onHover: (event, elements) => {
                        const target = event?.native?.target;
                        if (!target) return;
                        if (isPie) {
                            target.style.cursor = elements.length ? "pointer" : "default";
                            return;
                        }
                        const idx = elements[0]?.index;
                        target.style.cursor = (idx !== undefined && fullLabels[idx] === "Other") ? "pointer" : "default";
                    },
                    onClick: (event, elements) => {
                        if (!elements.length) return;
                        const idx = elements[0].index;
                        if ((isPie || fullLabels[idx] === "Other") && typeof callbacks.onCategoryClick === "function") {
                            callbacks.onCategoryClick(col, isPie ? 0 : shownTopCount);
                        }
                    },
                    plugins: {
                        legend: { display: isPie, position: "right" },
                        tooltip: {
                            callbacks: {
                                title: (items) => {
                                    const lbl = fullLabels[items[0]?.dataIndex] || "";
                                    return lbl === "Other" ? `Other (${Math.max(0, (info.nunique || 0) - shownTopCount)} remaining categories)` : lbl;
                                },
                                label: (item) => {
                                    const v = item.raw || 0;
                                    const pct = ((v / totalCat) * 100).toFixed(1);
                                    const lbl = fullLabels[item.dataIndex];
                                    return lbl === "Other"
                                        ? `Combined Count: ${v.toLocaleString()} (${pct}% • Click to inspect)`
                                        : `Count: ${v.toLocaleString()} (${pct}%)`;
                                }
                            }
                        }
                    },
                    scales: isPie ? {} : {
                        x: { ticks: { autoSkip: false, maxRotation: 35, minRotation: 0, font: { size: 10.5 } }, grid: { display: false } },
                        y: { beginAtZero: true }
                    }
                }
            };
        } else if (colType === "boolean" && charts.boolean_charts?.[col]) {
            const b = charts.boolean_charts[col];
            const totalBool = (b.values || []).reduce((s, x) => s + x, 0) || 1;
            return {
                type: "doughnut",
                data: {
                    labels: b.labels,
                    datasets: [{ data: b.values, backgroundColor: ["#10b981", "#ef4444"], borderWidth: 0 }]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    plugins: {
                        legend: { position: "right" },
                        tooltip: {
                            callbacks: {
                                label: (item) => {
                                    const v = item.raw || 0;
                                    const pct = ((v / totalBool) * 100).toFixed(1);
                                    return `${item.label}: ${v.toLocaleString()} (${pct}%)`;
                                }
                            }
                        }
                    }
                }
            };
        } else if (colType === "datetime" && charts.date_timelines?.[col]) {
            const d = charts.date_timelines[col];
            const rawDates = d.labels || [];
            return {
                type: "line",
                data: {
                    labels: rawDates,
                    datasets: [{
                        label: "Records",
                        data: d.values,
                        borderColor: "#4f46e5",
                        backgroundColor: "rgba(79, 70, 229, 0.12)",
                        pointRadius: 2,
                        pointHoverRadius: 5,
                        tension: 0.35,
                        fill: true
                    }]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    interaction: { mode: "index", intersect: false },
                    plugins: {
                        legend: { display: false },
                        tooltip: {
                            callbacks: { title: (items) => `Period: ${rawDates[items[0]?.dataIndex] || ""}` }
                        }
                    },
                    scales: {
                        x: {
                            ticks: {
                                autoSkip: false,
                                maxRotation: 0,
                                callback: function (val, index) {
                                    const lbl = rawDates[index] || "";
                                    const yr = lbl.slice(0, 4);
                                    const prevYr = index > 0 ? (rawDates[index - 1] || "").slice(0, 4) : "";
                                    return yr !== prevYr ? yr : "";
                                }
                            },
                            grid: { display: false }
                        },
                        y: { beginAtZero: true }
                    }
                }
            };
        } else if (colType === "free_text" && charts.free_text_charts?.[col]) {
            const f = charts.free_text_charts[col];
            const sentMode = ["negative", "positive", "neutral", "all"].includes(mode) ? mode : "negative";
            const sentBucket = f.by_sentiment?.[sentMode];

            const activeLabels = (sentBucket && sentBucket.labels?.length) ? sentBucket.labels : (f.labels || []);
            const activeValues = (sentBucket && sentBucket.values?.length) ? sentBucket.values : (f.values || []);
            const otherItems = (sentBucket && sentBucket.other_items) ? sentBucket.other_items : (f.other_items || []);

            const colorMap = { negative: "#ef4444", positive: "#10b981", neutral: "#64748b", all: "#8b5cf6" };
            const barColors = activeLabels.map(l => l === "Other" ? "#6366f1" : colorMap[sentMode]);

            return {
                type: "bar",
                data: {
                    labels: activeLabels,
                    datasets: [{
                        label: "Mentions",
                        data: activeValues,
                        backgroundColor: barColors,
                        borderRadius: 4,
                        minBarLength: 6
                    }]
                },
                options: {
                    indexAxis: "y",
                    responsive: true,
                    maintainAspectRatio: false,
                    interaction: { mode: "index", axis: "y", intersect: false },
                    onHover: (evt, els) => {
                        const target = evt?.native?.target;
                        if (!target) return;
                        const idx = els[0]?.index;
                        target.style.cursor = (idx !== undefined && activeLabels[idx] === "Other") ? "pointer" : "default";
                    },
                    onClick: (evt, els) => {
                        if (!els.length) return;
                        const idx = els[0].index;
                        if (activeLabels[idx] === "Other" && otherItems.length > 0 && typeof callbacks.onTextOtherClick === "function") {
                            callbacks.onTextOtherClick(col, sentMode, otherItems);
                        }
                    },
                    plugins: {
                        legend: { display: false },
                        tooltip: {
                            callbacks: {
                                label: (item) => {
                                    const lbl = activeLabels[item.dataIndex];
                                    return lbl === "Other"
                                        ? `Combined Mentions: ${item.raw.toLocaleString()} (Click to view ${otherItems.length} more terms)`
                                        : `Mentions: ${item.raw.toLocaleString()}`;
                                }
                            }
                        }
                    },
                    scales: { y: { ticks: { autoSkip: false } }, x: { beginAtZero: true } }
                }
            };
        }

        return null;
    }

    const SHARED_PALETTE = ["#4f46e5", "#10b981", "#f59e0b", "#06b6d4", "#ec4899", "#8b5cf6", "#14b8a6", "#f43f5e", "#64748b", "#3b82f6"];

    // 6. Shared Flat Chart.js Config Builder (Used by Analytics Workspace & Orion Studio)
    function buildFlatChartConfig(labels, values, cType, metricLabel) {
        if (cType === "pie") {
            return {
                type: "doughnut",
                data: {
                    labels,
                    datasets: [{ data: values, backgroundColor: labels.map((_, i) => SHARED_PALETTE[i % SHARED_PALETTE.length]), borderWidth: 0 }]
                },
                options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: "right" } } }
            };
        }
        const isArea = cType === "area" || cType === "date_cat_area";
        const isLine = isArea || cType === "line" || cType === "date_cat_line";
        const isHoriz = cType === "bar_horiz";
        return {
            type: isLine ? "line" : "bar",
            data: {
                labels,
                datasets: [{
                    label: metricLabel,
                    data: values,
                    backgroundColor: isLine ? "rgba(79, 70, 229, 0.16)" : labels.map((l) => l === "Others (Combined)" ? "#6366f1" : "#4f46e5"),
                    borderColor: "#4f46e5",
                    borderRadius: isLine ? 0 : 4,
                    tension: 0.3,
                    fill: isArea
                }]
            },
            options: {
                indexAxis: isHoriz ? "y" : "x",
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { display: false } },
                scales: { y: { beginAtZero: true } }
            }
        };
    }

    return {
        compactBinLabel,
        buildDtypeDonutConfig,
        buildMissingBarConfig,
        renderHeatmapTable,
        createFeatureCardDOM,
        buildFeatureChartConfig,
        buildFlatChartConfig
    };
})();
/**
 * core.js — Global DRY Utilities, API Client, Progress Controller, Chart, Dropdown & Bulb Managers
 */
window.AppCore = (function () {
    "use strict";

    let progressInterval = null;
    let activeAbortController = null;
    let currentOpenFixedDropdown = null;
    const globalCharts = new Map();

    // 1. XSS Escaping & Data Formatters
    function esc(v) {
        return String(v ?? "")
            .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
    }

    function isUnnamedCol(colName) {
        return /^unnamed:\s*\d+$/i.test(String(colName).trim());
    }

    function getValidColumns(columnsProfile) {
        return Object.keys(columnsProfile || {}).filter(c => !isUnnamedCol(c) && !columnsProfile[c]?.is_constant);
    }

    function fmtNum(n) {
        if (n === null || n === undefined || isNaN(n)) return "—";
        const num = Number(n);
        if (Math.abs(num) >= 1000) return num.toLocaleString(undefined, { maximumFractionDigits: 1 });
        if (Number.isInteger(num)) return String(num);
        return String(Number(num.toFixed(2)));
    }

    function truncateLabel(lbl, maxLen = 14) {
        const s = String(lbl ?? "");
        return s.length > maxLen ? s.slice(0, maxLen - 1) + "…" : s;
    }

    function formatToDDMMYYYY(isoDateStr) {
    if (!isoDateStr || !isoDateStr.includes("-")) return isoDateStr;
    const parts = isoDateStr.split("-");
    // What if time is attached? "2026-12-01T12:00:00"
    return parts.length === 3 ? `${parts[2]}-${parts[1]}-${parts[0]}` : isoDateStr;
}

    // 2. Unified Toast Notification
    function showToast(message, type = "info") {
        let container = document.getElementById("toast-container");
        if (!container) {
            container = document.createElement("div");
            container.id = "toast-container";
            document.body.appendChild(container);
        }
        const toast = document.createElement("div");
        toast.className = `toast-msg ${type}`;
        const icon = type === "success" ? "✅" : type === "error" ? "❌" : "ℹ️";
        toast.innerHTML = `<span>${icon}</span> <span>${esc(message)}</span>`;
        container.appendChild(toast);

        setTimeout(() => {
            toast.style.opacity = "0";
            toast.style.transform = "translateX(30px)";
            toast.style.transition = "all 0.25s ease";
            setTimeout(() => toast.remove(), 250);
        }, 3200);
    }

    // 3. Button Spinner Loader
    function setBtnLoading(btn, isLoading, loadingText = "Processing...") {
        if (!btn) return;
        if (isLoading) {
            btn.dataset.origHtml = btn.innerHTML;
            btn.disabled = true;
            btn.innerHTML = `<span class="btn-spinner"></span>${loadingText}`;
        } else {
            btn.disabled = false;
            if (btn.dataset.origHtml) btn.innerHTML = btn.dataset.origHtml;
        }
    }

    // 4. Central API Caller
    async function apiCall(url, opts = {}) {
        try {
            const res = await fetch(url, opts);
            if (res.status === 401) {
                document.getElementById("dashboard-view")?.classList.add("hidden");
                document.getElementById("login-view")?.classList.remove("hidden");
                throw new Error("Session expired, please login again.");
            }
            const body = await res.json().catch(() => ({}));
            if (!res.ok) {
                const detail = Array.isArray(body.detail)
                    ? body.detail.map(d => d.msg).join(", ")
                    : body.detail;
                throw new Error(detail || `Request failed (${res.status})`);
            }
            return body;
        } catch (err) {
            console.error("API Error:", err.message);
            throw err;
        }
    }

    // 5. Reusable File & Blob Download Helpers
    function triggerDownload(href, filename) {
        const a = document.createElement("a");
        a.style.display = "none";
        a.href = href;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => a.remove(), 250);
    }

    async function downloadApiBlob(url, fallbackFilename) {
        const res = await fetch(url);
        if (res.status === 401) {
            document.getElementById("dashboard-view")?.classList.add("hidden");
            document.getElementById("login-view")?.classList.remove("hidden");
            throw new Error("Session expired.");
        }
        if (!res.ok) throw new Error(`Export failed (${res.status})`);

        let filename = fallbackFilename;
        const disp = res.headers.get("Content-Disposition");
        if (disp && disp.includes("filename=")) {
            const match = disp.match(/filename="?([^"]+)"?/);
            if (match && match[1]) filename = match[1];
        }
        const blob = await res.blob();
        const objUrl = window.URL.createObjectURL(blob);
        triggerDownload(objUrl, filename);
        setTimeout(() => window.URL.revokeObjectURL(objUrl), 400);
    }

    // 6. Reusable Chart.js Instance Manager
    const Charts = {
        render(canvasId, config, customRegistry = globalCharts) {
            if (customRegistry.has(canvasId)) {
                try { customRegistry.get(canvasId).destroy(); } catch (e) {}
                customRegistry.delete(canvasId);
            }
            const canvas = document.getElementById(canvasId);
            if (!canvas) return null;
            const inst = new Chart(canvas.getContext("2d"), config);
            customRegistry.set(canvasId, inst);
            return inst;
        },
        mountInWrapper(wrapperId, canvasId, config, customRegistry = globalCharts) {
            const wrapper = document.getElementById(wrapperId);
            if (!wrapper) return null;
            if (customRegistry.has(canvasId)) {
                try { customRegistry.get(canvasId).destroy(); } catch (e) {}
                customRegistry.delete(canvasId);
            }
            wrapper.innerHTML = `<canvas id="${canvasId}"></canvas>`;
            return this.render(canvasId, config, customRegistry);
        },
        destroyAll(customRegistry = globalCharts) {
            customRegistry.forEach(ch => { try { ch.destroy(); } catch (e) {} });
            customRegistry.clear();
        }
    };

    // 7. Reusable 3-Dots Dropdown Positioning Manager
    function bindFixedDropdown(dropBtn, dropMenu) {
        dropBtn.onclick = (e) => {
            e.stopPropagation();
            if (currentOpenFixedDropdown && currentOpenFixedDropdown !== dropMenu) {
                currentOpenFixedDropdown.classList.remove("show");
            }
            if (dropMenu.classList.contains("show")) {
                dropMenu.classList.remove("show");
                currentOpenFixedDropdown = null;
                return;
            }
            dropMenu.classList.add("show");
            const btnRect = dropBtn.getBoundingClientRect();
            const menuH = dropMenu.offsetHeight;
            const menuW = dropMenu.offsetWidth;
            const openUp = (window.innerHeight - btnRect.bottom) < menuH + 12;
            dropMenu.style.top = `${openUp ? Math.max(8, btnRect.top - menuH - 6) : btnRect.bottom + 6}px`;
            dropMenu.style.left = `${Math.max(8, btnRect.right - menuW)}px`;
            currentOpenFixedDropdown = dropMenu;
        };
    }

    function closeFixedDropdown() {
        if (currentOpenFixedDropdown) {
            currentOpenFixedDropdown.classList.remove("show");
            currentOpenFixedDropdown = null;
        }
    }

    // 8. Section Fade Switcher & Unified Sidebar State Manager
    function fadeSwitchSection(hideEl, showEl, onShown) {
        if (hideEl) hideEl.classList.add("hidden-section");
        if (showEl) showEl.classList.remove("hidden-section");
        if (typeof onShown === "function") onShown();
    }

    function setSidebarCollapsed(isCollapsed, showNudge = false, hideTopIcons = false) {
        const sidebar = document.getElementById("sidebar");
        const sidebarNudge = document.getElementById("sidebar-nudge");
        const topLinks = document.getElementById("top-action-links");

        if (sidebar) {
            sidebar.classList.toggle("collapsed", isCollapsed);
            document.body.classList.toggle("sidebar-is-collapsed", isCollapsed);
            document.documentElement.style.setProperty("--sidebar-offset", isCollapsed ? "0px" : "260px");
        }
        if (sidebarNudge) sidebarNudge.classList.toggle("hidden", !showNudge);
        if (topLinks) topLinks.classList.toggle("hidden", hideTopIcons);
    }

    // 9. Global Flying Progress Widget Controller (Draggable + Auto-Collapse)
    let progressActive = false;
    let progressCustomPos = null; // { left, top } when dragged by user
    let progressJustDragged = false;
    let progressOpenedAt = 0;

    function applyProgressPosition(pw) {
        if (!pw) return;
        if (progressCustomPos) {
            pw.style.left = `${progressCustomPos.left}px`;
            pw.style.top = `${progressCustomPos.top}px`;
            pw.style.transform = "scale(1)";
        } else {
            pw.style.left = "";
            pw.style.top = "";
            pw.style.transform = "";
        }
    }

    function clearProgressInlinePos(pw) {
        if (!pw) return;
        pw.style.left = "";
        pw.style.top = "";
        pw.style.transform = "";
    }

    const Progress = {
        isActive() {
            return progressActive;
        },
        isExpanded() {
            const pw = document.getElementById("progress-widget");
            return Boolean(progressActive && pw && !pw.classList.contains("widget-hidden"));
        },
        minimize() {
            if (!progressActive) return;
            const pw = document.getElementById("progress-widget");
            const fi = document.getElementById("floating-icon");
            clearProgressInlinePos(pw);
            pw?.classList.add("widget-hidden");
            fi?.classList.remove("icon-hidden");
        },
        expand() {
            if (!progressActive) return;
            progressOpenedAt = Date.now();
            const pw = document.getElementById("progress-widget");
            const fi = document.getElementById("floating-icon");
            fi?.classList.add("icon-hidden");
            applyProgressPosition(pw);
            pw?.classList.remove("widget-hidden");
        },
        start(titleText, statusText, initialPct = 15, stepText = null, abortCtrl = null) {
            activeAbortController = abortCtrl;
            progressActive = true;
            progressCustomPos = null;
            progressOpenedAt = Date.now();

            const pw = document.getElementById("progress-widget");
            const fi = document.getElementById("floating-icon");
            const pt = document.getElementById("progress-title");
            const pf = document.getElementById("progress-fill");
            const ps = document.getElementById("progress-status");

            clearProgressInlinePos(pw);
            if (pw) pw.classList.remove("widget-hidden");
            if (fi) fi.classList.add("icon-hidden");
            if (pt) pt.textContent = titleText;
            if (pf) {
                pf.style.width = `${initialPct}%`;
                pf.style.backgroundColor = "var(--accent)";
            }
            if (ps) ps.textContent = statusText;

            if (progressInterval) clearInterval(progressInterval);
            if (stepText) {
                let pct = initialPct;
                progressInterval = setInterval(() => {
                    if (pct < 88) {
                        pct = Math.min(88, pct + Math.floor(Math.random() * 8) + 4);
                        if (pf) pf.style.width = `${pct}%`;
                        if (ps) ps.textContent = `${pct}% • ${stepText}`;
                    }
                }, 400);
            }
        },
        complete(titleText, statusText) {
            if (progressInterval) { clearInterval(progressInterval); progressInterval = null; }
            activeAbortController = null;
            const pt = document.getElementById("progress-title");
            const pf = document.getElementById("progress-fill");
            const ps = document.getElementById("progress-status");
            if (pf) { pf.style.width = "100%"; pf.style.backgroundColor = "#10b981"; }
            if (pt && titleText) pt.textContent = titleText;
            if (ps && statusText) ps.textContent = statusText;
            setTimeout(() => this.hide(), 600);
        },
        fail(titleText, errorMsg) {
            if (progressInterval) { clearInterval(progressInterval); progressInterval = null; }
            activeAbortController = null;
            const pt = document.getElementById("progress-title");
            const pf = document.getElementById("progress-fill");
            const ps = document.getElementById("progress-status");
            if (pf) { pf.style.width = "100%"; pf.style.backgroundColor = "var(--danger)"; }
            if (pt) pt.textContent = titleText || "Failed";
            if (ps) ps.textContent = errorMsg || "Error";
            setTimeout(() => this.hide(), 1400);
        },
        hide() {
            if (progressInterval) { clearInterval(progressInterval); progressInterval = null; }
            activeAbortController = null;
            progressActive = false;
            progressCustomPos = null;
            const pw = document.getElementById("progress-widget");
            const fi = document.getElementById("floating-icon");
            const pf = document.getElementById("progress-fill");
            clearProgressInlinePos(pw);
            pw?.classList.add("widget-hidden");
            fi?.classList.add("icon-hidden");
            if (pf) pf.style.width = "0%";
        },
        terminate() {
            if (!activeAbortController) {
                this.hide();
                return;
            }
            activeAbortController.abort();
            activeAbortController = null;
            this.fail("Upload Terminated", "Cancelled by user");
            showToast("Upload terminated.", "info");
        }
    };

    // 10. Global Floating Insights Bulb Notepad (Reusable across Profiler, Workspace, SentimentIQ)
    const Bulb = {
        uploadId: null,
        insights: [],
        activeSectionLabel: "Data Profiler",
        taggedFeature: null,
        onDirtyCallback: null,

        ensureDOM() {
            if (document.getElementById("bulb-drawer")) return;
            const drawer = document.createElement("div");
            drawer.id = "bulb-drawer";
            drawer.className = "hidden";
            drawer.style.cssText = "position: fixed; bottom: 5.5rem; right: 2rem; width: 380px; max-height: 72vh; background: var(--surface); border: 1px solid var(--border); border-radius: 14px; box-shadow: 0 20px 40px rgba(15,23,42,0.18); z-index: 9996; display: flex; flex-direction: column; overflow: hidden;";
            drawer.innerHTML = `
                <div style="padding: 1rem 1.25rem; background: #f8fafc; border-bottom: 1px solid var(--border); display: flex; justify-content: space-between; align-items: center;">
                    <div>
                        <h4 style="margin: 0; font-size: 1rem; color: var(--text-main);">💡 Session Insights Notepad</h4>
                        <span id="bulb-active-section-tag" style="font-size: 0.76rem; color: var(--accent); font-weight: 600;">Section: High-Level Observations</span>
                    </div>
                    <button id="btn-close-bulb-drawer" class="btn-icon" style="font-size: 1.25rem;">&times;</button>
                </div>
                <div style="padding: 1rem 1.25rem; border-bottom: 1px solid var(--border);">
                    <textarea id="bulb-note-input" rows="3" placeholder="Write your observation or anomaly note here..." style="width: 100%; padding: 0.65rem; border: 1px solid var(--border); border-radius: 8px; font-size: 0.88rem; resize: none; outline: none;"></textarea>
                    <button id="btn-save-bulb-note" class="btn-primary" style="margin-top: 0.5rem; padding: 0.55rem;">+ Add Insight Bullet</button>
                </div>
                <div id="bulb-notes-list" style="flex: 1; overflow-y: auto; padding: 1rem 1.25rem; display: flex; flex-direction: column; gap: 1rem;"></div>
            `;
            document.body.appendChild(drawer);

            document.getElementById("floating-bulb")?.addEventListener("click", (e) => {
                e.stopPropagation();
                document.getElementById("bulb-drawer")?.classList.toggle("hidden");
            });
            document.getElementById("btn-close-bulb-drawer")?.addEventListener("click", (e) => {
                e.stopPropagation();
                document.getElementById("bulb-drawer")?.classList.add("hidden");
            });
            document.getElementById("btn-save-bulb-note")?.addEventListener("click", () => this.saveNote());
        },

        setVisible(visible) {
            this.ensureDOM();
            const bulb = document.getElementById("floating-bulb");
            const drawer = document.getElementById("bulb-drawer");
            if (bulb) bulb.classList.toggle("hidden", !visible);
            if (!visible && drawer) drawer.classList.add("hidden");
        },

        setSection(label) {
            this.activeSectionLabel = label || "Data Profiler";
            const tag = document.getElementById("bulb-active-section-tag");
            if (tag && !this.taggedFeature) tag.textContent = `Section: ${this.activeSectionLabel}`;
        },

        openForFeature(featureName) {
            this.ensureDOM();
            this.taggedFeature = featureName;
            const drawer = document.getElementById("bulb-drawer");
            const input = document.getElementById("bulb-note-input");
            const tag = document.getElementById("bulb-active-section-tag");
            drawer?.classList.remove("hidden");
            if (tag) tag.textContent = `Tagging Feature: ${featureName}`;
            input?.focus();
        },

        async init(uploadId, onDirtyCallback = null) {
            this.ensureDOM();
            this.uploadId = uploadId;
            this.onDirtyCallback = onDirtyCallback;
            this.taggedFeature = null;
            if (!uploadId) {
                this.insights = [];
                this.render();
                return;
            }
            try {
                const res = await apiCall(`/api/insight/${uploadId}`);
                this.insights = res.insights || [];
                this.render();
            } catch (e) {}
        },

        async saveNote() {
            const input = document.getElementById("bulb-note-input");
            const noteText = input?.value.trim();
            if (!noteText || !this.uploadId) return;

            const sectionLabel = this.taggedFeature
                ? `${this.activeSectionLabel} • ${this.taggedFeature}`
                : this.activeSectionLabel;

            const normNote = noteText.replace(/\s+/g, " ").toLowerCase();
            const isDuplicate = this.insights.some(ins =>
                String(ins.chart_type || "").trim() === sectionLabel &&
                String(ins.note || "").replace(/\s+/g, " ").trim().toLowerCase() === normNote
            );
            if (isDuplicate) {
                showToast("Already added in notes", "info");
                return;
            }

            try {
                await apiCall("/api/insight", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ upload_id: this.uploadId, chart_type: sectionLabel, note: noteText })
                });
                input.value = "";
                this.taggedFeature = null;
                this.setSection(this.activeSectionLabel);
                if (typeof this.onDirtyCallback === "function") this.onDirtyCallback();
                await this.init(this.uploadId, this.onDirtyCallback);
                showToast("Note Added", "success");
            } catch (err) {
                showToast(err.message, "error");
            }
        },

        render() {
            const badge = document.getElementById("bulb-badge-count");
            const listEl = document.getElementById("bulb-notes-list");
            if (badge) badge.textContent = this.insights.length;
            if (!listEl) return;

            if (this.insights.length === 0) {
                listEl.innerHTML = `<div style="text-align: center; color: var(--text-muted); font-size: 0.85rem; padding: 1.5rem 0;">No observations recorded yet. Switch to any tab and note down your key takeaways!</div>`;
                return;
            }

            const legacyProfilerTabs = new Set([
                "High-Level Observations", "Metrics & Distributions",
                "Segments & Groups", "Timeline Trends", "Text Analysis & Sentiment"
            ]);
            const normalizeCat = (raw) => {
                const s = String(raw || "Data Profiler").trim();
                const parts = s.split(" • ");
                if (legacyProfilerTabs.has(parts[0].trim())) {
                    return parts.length > 1 ? `Data Profiler • ${parts.slice(1).join(" • ")}` : "Data Profiler";
                }
                return s;
            };

            const grouped = {};
            this.insights.forEach(ins => {
                const cat = normalizeCat(ins.chart_type);
                if (!grouped[cat]) grouped[cat] = [];
                grouped[cat].push(ins);
            });
            
            listEl.innerHTML = Object.entries(grouped).map(([cat, items]) => `
                <div style="background: #f8fafc; border: 1px solid var(--border); border-radius: 8px; padding: 0.75rem;">
                    <div style="font-size: 0.78rem; font-weight: 700; color: var(--accent); text-transform: uppercase; margin-bottom: 0.4rem;">${esc(cat)}</div>
                    <ul style="margin: 0; padding-left: 1.1rem; font-size: 0.86rem; color: var(--text-main); display: flex; flex-direction: column; gap: 0.35rem;">
                        ${items.map(it => `<li>${esc(it.note)}</li>`).join("")}
                    </ul>
                </div>
            `).join("");

            document.dispatchEvent(new CustomEvent("bulb:updated", { detail: { insights: this.insights } }));
        },

        hasNoteForContext(contextSubstr, noteSubstr = "") {
            const ctxTarget = String(contextSubstr || "").toLowerCase();
            const noteTarget = String(noteSubstr || "").replace(/\s+/g, " ").trim().toLowerCase();
            return this.insights.some(ins => {
                const matchCtx = !ctxTarget || String(ins.chart_type || "").toLowerCase().includes(ctxTarget);
                const matchNote = !noteTarget || String(ins.note || "").replace(/\s+/g, " ").trim().toLowerCase() === noteTarget;
                return matchCtx && matchNote;
            });
        },

        getCount() { return this.insights.length; },
        clear() { this.uploadId = null; this.insights = []; this.render(); this.setVisible(false); }
    };

    document.addEventListener("DOMContentLoaded", () => {
        const pw = document.getElementById("progress-widget");
        const fi = document.getElementById("floating-icon");

        document.getElementById("btn-min-progress")?.addEventListener("click", (e) => {
            e.stopPropagation();
            Progress.minimize();
        });
        fi?.addEventListener("click", (e) => {
            e.stopPropagation();
            Progress.expand();
        });
        document.getElementById("btn-terminate-upload")?.addEventListener("click", (e) => {
            e.stopPropagation();
            Progress.terminate();
        });

        // Smooth Pointer Dragging for #progress-widget across the entire viewport
        if (pw) {
            let isDragging = false;
            let startX = 0, startY = 0, origLeft = 0, origTop = 0;

            pw.addEventListener("pointerdown", (e) => {
                if (e.target.closest("button")) return;
                const rect = pw.getBoundingClientRect();
                isDragging = true;
                progressJustDragged = false;
                startX = e.clientX;
                startY = e.clientY;
                origLeft = rect.left;
                origTop = rect.top;

                pw.style.transition = "none";
                pw.style.left = `${origLeft}px`;
                pw.style.top = `${origTop}px`;
                pw.style.transform = "scale(1)";
                pw.classList.add("is-dragging");
                pw.setPointerCapture?.(e.pointerId);
            });

            pw.addEventListener("pointermove", (e) => {
                if (!isDragging) return;
                const dx = e.clientX - startX;
                const dy = e.clientY - startY;
                if (Math.abs(dx) > 3 || Math.abs(dy) > 3) progressJustDragged = true;

                const maxLeft = Math.max(8, window.innerWidth - pw.offsetWidth - 8);
                const maxTop = Math.max(8, window.innerHeight - pw.offsetHeight - 8);
                const nextLeft = Math.min(maxLeft, Math.max(8, origLeft + dx));
                const nextTop = Math.min(maxTop, Math.max(8, origTop + dy));

                pw.style.left = `${nextLeft}px`;
                pw.style.top = `${nextTop}px`;
                progressCustomPos = { left: nextLeft, top: nextTop };
            });

            const endDrag = (e) => {
                if (!isDragging) return;
                isDragging = false;
                pw.style.transition = "";
                pw.classList.remove("is-dragging");
                try { pw.releasePointerCapture?.(e.pointerId); } catch (err) {}
                if (progressJustDragged) {
                    setTimeout(() => { progressJustDragged = false; }, 60);
                }
            };
            pw.addEventListener("pointerup", endDrag);
            pw.addEventListener("pointercancel", endDrag);
        }

        document.addEventListener("click", (e) => {
            if (!e.target.closest(".action-dropdown")) {
                closeFixedDropdown();
                document.querySelectorAll(".chart-action-menu.show").forEach(m => m.classList.remove("show"));
            }

            // Auto-collapse expanded Progress Bar into floating icon when clicking anywhere outside it
            if (!progressJustDragged && Progress.isExpanded() && (Date.now() - progressOpenedAt > 150)) {
                if (!e.target.closest("#progress-widget, #floating-icon")) {
                    Progress.minimize();
                }
            }

            // 1. Close Bulb Notes Drawer on outside click
            const bulbDrawer = document.getElementById("bulb-drawer");
            if (bulbDrawer && !bulbDrawer.classList.contains("hidden")) {
                const clickedInsideBulb = e.target.closest("#bulb-drawer, #floating-bulb");
                const clickedNoteTrigger = e.target.closest(
                    '[id^="add-ins-"], [id^="note-btn-"], [id^="note-orion-msg-"], #btn-prof-add-advice-note, #btn-sent-add-advice-note, #btn-orion-add-advice-note'
                );
                if (!clickedInsideBulb && !clickedNoteTrigger) {
                    bulbDrawer.classList.add("hidden");
                }
            }

            // 2. Close All Features Explorer accordion bar when clicking outside it
            const explorerBody = document.getElementById("explorer-body");
            if (explorerBody && !explorerBody.classList.contains("hidden")) {
                if (!e.target.closest("#feature-explorer-box")) {
                    explorerBody.classList.add("hidden");
                    const chev = document.getElementById("explorer-chevron");
                    if (chev) chev.textContent = "▼";
                }
            }

            // 3. Close any open full-screen overlay modal when clicking its dark backdrop
            const overlayIds = [
                "duplicates-modal", "category-sheet-modal", "compare-popup-modal", "heatmap-custom-modal",
                "sent-cluster-explorer-modal", "insights-detail-modal", "discard-session-modal",
                "logout-intercept-modal", "export-pdf-modal", "prop-modal", "rename-modal",
                "delete-modal", "share-modal", "ws-discard-session-modal", "orion-discard-session-modal",
                "load-modal", "admin-details-modal", "admin-charts-modal", "custom-date-modal", "export-format-modal"
            ];
            for (const id of overlayIds) {
                const modalEl = document.getElementById(id);
                if (modalEl && !modalEl.classList.contains("hidden") && e.target === modalEl) {
                    modalEl.classList.add("hidden");
                    if (id === "compare-popup-modal") {
                        modalEl.querySelectorAll("canvas").forEach(c => {
                            try { window.Chart?.getChart(c)?.destroy(); } catch (err) {}
                        });
                    }
                }
            }
        });
        window.addEventListener("resize", closeFixedDropdown);
        window.addEventListener("scroll", closeFixedDropdown, true);
    });

    return {
        esc,
        isUnnamedCol,
        fmtNum,
        truncateLabel,
        formatToDDMMYYYY,
        showToast,
        setBtnLoading,
        apiCall,
        triggerDownload,
        downloadApiBlob,
        Charts,
        bindFixedDropdown,
        closeFixedDropdown,
        fadeSwitchSection,
        setSidebarCollapsed,
        getValidColumns,
        Progress,
        Bulb
    };
})();
/**
 * app.js — Core SPA Router, Auth, Profile, File Manager & My Usage
 */
document.addEventListener("DOMContentLoaded", () => {
    "use strict";

    const {
        esc, showToast, setBtnLoading, apiCall,
        Charts, bindFixedDropdown, fadeSwitchSection, setSidebarCollapsed, Progress
    } = window.AppCore;

    // --- 1. CORE ELEMENTS & NAVIGATION ---
    const loginView = document.getElementById("login-view");
    const dashboardView = document.getElementById("dashboard-view");
    const loginForm = document.getElementById("login-form");
    const breadcrumbs = document.getElementById("breadcrumbs");
    const topActionLinks = document.getElementById("top-action-links");

    const btnProfile = document.getElementById("btn-profile");
    const btnFileManager = document.getElementById("btn-file-manager");
    const btnSavedInsights = document.getElementById("btn-saved-insights");
    const btnMyUsage = document.getElementById("btn-my-usage");
    const navOverview = document.getElementById("nav-overview");
    const navAnalyticsWorkspace = document.getElementById("nav-analytics-workspace");
    const navProcessing = document.getElementById("nav-processing");
    const navOrion = document.getElementById("nav-orion");
    const navAdminPanel = document.getElementById("nav-admin-panel");
    const btnChangePassword = document.getElementById("open-password-change");

    const views = {
        workspace: document.getElementById("workspace-view"),
        profilerReport: document.getElementById("profiler-report-view"),
        analyticsLobby: document.getElementById("analytics-lobby-view"),
        analyticsRoom: document.getElementById("analytics-room-view"),
        orionLobby: document.getElementById("orion-lobby-view"),
        orionRoom: document.getElementById("orion-room-view"),
        dpLobby: document.getElementById("dp-lobby-view"),
        dpRoom: document.getElementById("dp-room-view"),
        sentimentLobby: document.getElementById("sentiment-lobby-view"),
        sentimentRoom: document.getElementById("sentiment-room-view"),
        savedInsights: document.getElementById("saved-insights-view"),
        profile: document.getElementById("profile-view"),
        password: document.getElementById("password-view"),
        fileManager: document.getElementById("file-manager-view"),
        myUsage: document.getElementById("my-usage-view"),
        adminPanel: document.getElementById("admin-panel-view")
    };

    let activeUploadId = null;
    let usageState = { used: 0, quota: 50 };
    let chartReq = 0;
    let currentUploadController = null;

    // --- 2. CENTRALIZED UNSAVED GUARD & LOGOUT ---
    function getActiveUnsavedTool() {
        const tools = [
            { name: "Data Profiler", mod: window.ChartEngine },
            { name: "Analytics Workspace", mod: window.WorkspaceEngine },
            { name: "Orion", mod: window.OrionEngine },
            { name: "Data Processing", mod: window.DataProcessing },
            { name: "SentimentIQ", mod: window.SentimentEngine }
        ];
        return tools.find(t => t.mod?.hasUnsavedSession?.()) || null;
    }

    window.addEventListener("beforeunload", (e) => {
        if (getActiveUnsavedTool()) {
            e.preventDefault();
            e.returnValue = "";
        }
    });

    async function performSmoothLogout() {
        const screen = document.getElementById("nexora-logout-screen");
        document.getElementById("auth-transition-overlay")?.classList.add("hidden");
        screen?.classList.remove("hidden");

        const startTs = Date.now();
        try {
            await fetch("/logout", { method: "POST" });
        } catch (err) {
            console.error("Logout failed", err);
        }
        // Keep the logout screen visible long enough to actually be seen (~3.3s, matches the 3s bar)
        const remaining = Math.max(0, 3300 - (Date.now() - startTs));
        setTimeout(() => {
            try { sessionStorage.setItem("nexora_after_logout", "1"); } catch (e) {}
            window.location.reload();
        }, remaining);
    }

    document.getElementById("logout-btn")?.addEventListener("click", async () => {
        const unsaved = getActiveUnsavedTool();
        if (!unsaved) {
            await performSmoothLogout();
            return;
        }

        const modal = document.getElementById("logout-intercept-modal");
        const msgEl = modal?.querySelector("p");
        if (msgEl) {
            msgEl.textContent = `You have an active unsaved ${unsaved.name} session. Please save or discard it before logging out.`;
        }
        modal?.classList.remove("hidden");

        document.getElementById("btn-logout-save").onclick = async () => {
            const ok = await unsaved.mod.saveSession?.();
            if (ok !== false) {
                modal?.classList.add("hidden");
                await performSmoothLogout();
            }
        };
        document.getElementById("btn-logout-discard").onclick = async () => {
            modal?.classList.add("hidden");
            await unsaved.mod.discardSession?.();
            await performSmoothLogout();
        };
        document.getElementById("btn-logout-cancel").onclick = () => modal?.classList.add("hidden");
    });

    // --- 3. PROFILE MANAGEMENT LOGIC ---
    const expYears = document.getElementById("prof-exp-years");
    const expMonths = document.getElementById("prof-exp-months");
    if (expYears && expMonths) {
        for (let i = 2; i <= 50; i++) expYears.innerHTML += `<option value="${i}">${i} Years</option>`;
        for (let i = 2; i <= 11; i++) expMonths.innerHTML += `<option value="${i}">${i} Months</option>`;
    }

    const skillsInput = document.getElementById("prof-skills-input");
    const tagsWrapper = document.getElementById("tags-wrapper");
    const hiddenSkills = document.getElementById("prof-skills");
    let tagsArray = [];

    window.renderTags = function () {
        if (!tagsWrapper) return;
        tagsWrapper.innerHTML = "";
        tagsArray.forEach((tag, index) => {
            const tagEl = document.createElement("span");
            tagEl.style.cssText = "background: #e0e7ff; color: #4f46e5; padding: 0.2rem 0.6rem; border-radius: 16px; font-size: 0.85rem; display: inline-flex; align-items: center; gap: 0.4rem; font-weight: 600;";
            tagEl.innerHTML = `${esc(tag)} <span style="cursor: pointer; font-size: 1.1rem; line-height: 1;" onclick="removeTag(${index})">&times;</span>`;
            tagsWrapper.appendChild(tagEl);
        });
        if (hiddenSkills) hiddenSkills.value = tagsArray.join(", ");
    };

    window.removeTag = function (index) {
        tagsArray.splice(index, 1);
        renderTags();
    };

    function addTagFromInput() {
        if (!skillsInput) return;
        const val = skillsInput.value.trim().replace(/^,+|,+$/g, "");
        if (val && !tagsArray.includes(val)) {
            tagsArray.push(val);
            skillsInput.value = "";
            renderTags();
        } else {
            skillsInput.value = "";
        }
    }

    if (skillsInput) {
        skillsInput.addEventListener("keydown", (e) => {
            if (e.key === "Enter" || e.key === ",") { e.preventDefault(); addTagFromInput(); }
        });
        skillsInput.addEventListener("blur", addTagFromInput);
    }

    const eduSelect = document.getElementById("prof-edu-select");
    const eduOther = document.getElementById("prof-edu-other");
    const hiddenEdu = document.getElementById("prof-edu");

    if (eduSelect && eduOther) {
        eduSelect.addEventListener("change", () => {
            if (eduSelect.value === "Other") {
                eduOther.classList.remove("hidden");
                eduOther.focus();
            } else {
                eduOther.classList.add("hidden");
                eduOther.value = "";
            }
        });
    }

    let userRoleState = "analyst";
    const PROFILE_FIELDS = {
        "prof-fname": "first_name", "prof-lname": "last_name", "prof-email": "email", "prof-phone": "phone",
        "prof-empid": "employee_id", "prof-designation": "designation", "prof-dept": "department",
        "prof-team": "team", "prof-manager": "manager_name", "prof-emptype": "employment_type",
        "prof-doj": "date_of_joining", "prof-workloc": "work_location", "prof-address": "address",
        "prof-city": "city_state", "prof-pin": "pin_code", "prof-country": "country",
        "prof-skills": "skills", "prof-exp": "experience_years", "prof-edu": "education",
        "prof-college": "college_university"
    };
    const READONLY_FIELDS = new Set([
        "prof-fname", "prof-lname", "prof-email", "prof-empid",
        "prof-designation", "prof-dept", "prof-team",
        "prof-manager", "prof-emptype", "prof-doj", "prof-workloc"
    ]);

    async function loadProfile() {
        try {
            const data = await apiCall("/api/profile");
            const p = data.profile || {};
            userRoleState = p.role || "analyst";

            if (userRoleState === "admin" || userRoleState === "superuser") {
                document.getElementById("analyst-profile-content").classList.add("hidden");
                document.getElementById("admin-profile-content").classList.remove("hidden");

                document.getElementById("admin-username").value = p.username || "Superuser";
                document.getElementById("admin-email").value = p.email || "";
                document.getElementById("admin-phone").value = p.phone || "";

                const supportInput = document.getElementById("admin-support");
                supportInput.value = data.support_email || "Not configured";

                const copyBtn = document.getElementById("copy-support-btn");
                if (copyBtn) {
                    copyBtn.onclick = async () => {
                        try {
                            await navigator.clipboard.writeText(supportInput.value);
                            const originalSVG = copyBtn.innerHTML;
                            copyBtn.innerHTML = `<svg width="18" height="18" fill="none" stroke="#10b981" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"></path></svg>`;
                            showToast("Copied", "success");
                            setTimeout(() => copyBtn.innerHTML = originalSVG, 2000);
                        } catch (err) {}
                    };
                }
            } else {
                document.getElementById("admin-profile-content").classList.add("hidden");
                document.getElementById("analyst-profile-content").classList.remove("hidden");

                for (const [id, col] of Object.entries(PROFILE_FIELDS)) {
                    const el = document.getElementById(id);
                    if (el) el.value = p[col] || "";
                }

                tagsArray = (hiddenSkills && hiddenSkills.value)
                    ? hiddenSkills.value.split(",").map(s => s.trim()).filter(Boolean)
                    : [];
                renderTags();

                const expVal = document.getElementById("prof-exp")?.value || "";
                if (expYears && expMonths) {
                    let y = 0, m = 0;
                    const yMatch = expVal.match(/(\d+)\s*Year/i);
                    const mMatch = expVal.match(/(\d+)\s*Month/i);
                    if (yMatch || mMatch) {
                        if (yMatch) y = parseInt(yMatch[1]);
                        if (mMatch) m = parseInt(mMatch[1]);
                    } else if (expVal && !isNaN(parseFloat(expVal))) {
                        const floatVal = parseFloat(expVal);
                        y = Math.floor(floatVal);
                        m = Math.round((floatVal - y) * 12);
                    }
                    expYears.value = y;
                    expMonths.value = m;
                }

                if (eduSelect && eduOther && hiddenEdu) {
                    const savedEdu = (hiddenEdu.value || "").trim();
                    const standardOptions = Array.from(eduSelect.options).map(o => o.value).filter(v => v && v !== "Other");
                    if (!savedEdu) {
                        eduSelect.value = "";
                        eduOther.classList.add("hidden");
                        eduOther.value = "";
                    } else if (standardOptions.includes(savedEdu)) {
                        eduSelect.value = savedEdu;
                        eduOther.classList.add("hidden");
                        eduOther.value = "";
                    } else {
                        eduSelect.value = "Other";
                        eduOther.classList.remove("hidden");
                        eduOther.value = savedEdu;
                    }
                }
            }
        } catch (err) { console.error("Profile load error", err); }
    }

    const saveProfileBtn = document.getElementById("save-profile-btn");
    if (saveProfileBtn) {
        saveProfileBtn.addEventListener("click", async () => {
            addTagFromInput();
            setBtnLoading(saveProfileBtn, true, "Saving...");
            const payload = {};

            if (userRoleState === "admin" || userRoleState === "superuser") {
                const adminPhone = document.getElementById("admin-phone").value;
                payload.phone = adminPhone ? adminPhone.trim() : "";
            } else {
                if (expYears && expMonths) {
                    const y = parseInt(expYears.value);
                    const m = parseInt(expMonths.value);
                    let expStr = "";
                    if (y > 0) expStr += `${y} Year${y > 1 ? "s" : ""} `;
                    if (m > 0) expStr += `${m} Month${m > 1 ? "s" : ""}`;
                    if (y === 0 && m === 0) expStr = "0 Years";
                    document.getElementById("prof-exp").value = expStr.trim();
                }
                if (eduSelect && eduOther && hiddenEdu) {
                    hiddenEdu.value = eduSelect.value === "Other" ? eduOther.value.trim() : eduSelect.value;
                }
                for (const [id, col] of Object.entries(PROFILE_FIELDS)) {
                    if (!READONLY_FIELDS.has(id)) {
                        const el = document.getElementById(id);
                        if (el) payload[col] = el.value.trim();
                    }
                }
            }

            try {
                await apiCall("/api/profile", {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(payload)
                });
                showToast("Saved", "success");
                loadProfile();
                window.scrollTo({ top: 0, behavior: "smooth" });
            } catch (err) {
                showToast(err.message, "error");
            } finally {
                setBtnLoading(saveProfileBtn, false);
            }
        });
    }

    // --- 4. UI ROUTING & IN-APP NOTIFICATIONS ---
    let notifPollTimer = null;

    async function loadNotifications() {
        try {
            const res = await apiCall("/api/notifications");
            const items = res.items || [];
            const unreadCount = res.unread_count || 0;

            const dot = document.getElementById("notif-red-dot");
            if (dot) dot.classList.toggle("hidden", unreadCount === 0);

            const listEl = document.getElementById("notif-list");
            if (!listEl) return;

            if (!items.length) {
                listEl.innerHTML = `<div style="padding: 2.25rem 1.25rem; text-align: center; color: var(--text-muted); font-size: 0.86rem;">No notifications yet.</div>`;
                return;
            }

            listEl.innerHTML = items.map(n => {
                const isUnread = Number(n.is_read) === 0;
                const bg = isUnread ? "#eef2ff" : "var(--surface)";
                const cursor = n.link_view ? "pointer" : "default";
                const timeStr = new Date(n.created_at * 1000).toLocaleString();
                return `
                    <div class="notif-item" data-view="${esc(n.link_view || "")}" style="padding: 0.85rem 1.15rem; border-bottom: 1px solid var(--border); background: ${bg}; cursor: ${cursor}; transition: background 0.15s;">
                        <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.5rem; margin-bottom: 0.2rem;">
                            <strong style="font-size: 0.85rem; color: var(--text-main);">${esc(n.title)}</strong>
                            ${isUnread ? `<span style="width: 7px; height: 7px; border-radius: 50%; background: var(--accent); flex-shrink: 0;"></span>` : ""}
                        </div>
                        <div style="font-size: 0.82rem; color: var(--text-muted); line-height: 1.4; margin-bottom: 0.3rem;">${esc(n.message)}</div>
                        <div style="font-size: 0.72rem; color: #94a3b8;">${esc(timeStr)}</div>
                    </div>
                `;
            }).join("");

            listEl.querySelectorAll(".notif-item").forEach(el => {
                el.addEventListener("click", () => {
                    const targetView = el.dataset.view;
                    document.getElementById("notif-popover")?.classList.add("hidden");
                    if (targetView && views[targetView]) switchView(targetView);
                });
            });
        } catch (e) {}
    }

    async function showDashboard() {
        loginView.classList.add("hidden");
        dashboardView.classList.remove("hidden");
        try {
            const me = await apiCall("/api/me");
            userRoleState = me.role || "analyst";
            if (navAdminPanel) navAdminPanel.classList.toggle("hidden", userRoleState !== "admin");
        } catch (e) {}
        switchView("workspace");
        loadNotifications();
        if (notifPollTimer) clearInterval(notifPollTimer);
        notifPollTimer = setInterval(() => {
            if (!document.hidden) loadNotifications();
        }, 45000);
    }

    function showLogin() {
        dashboardView.classList.add("hidden");
        loginView.classList.remove("hidden");
    }

    function updateBreadcrumbs(paths) {
        breadcrumbs.innerHTML = "";
        paths.forEach((path, index) => {
            const span = document.createElement("span");
            const isSub = index > 0;
            if (index === paths.length - 1) {
                span.className = isSub ? "current-page breadcrumb-sub" : "current-page";
                span.innerText = path.text;
                breadcrumbs.appendChild(span);
            } else {
                const isActionable = Boolean(path.viewId);
                span.className = isActionable ? "breadcrumb-link" : "breadcrumb-static";
                span.innerText = path.text;
                if (isActionable) span.onclick = () => switchView(path.viewId);
                const separator = document.createElement("span");
                separator.className = "breadcrumb-separator";
                separator.innerText = " / ";
                breadcrumbs.append(span, separator);
            }
        });
    }

    function switchView(viewName) {
        document.getElementById("floating-bulb")?.classList.add("hidden");
        document.getElementById("bulb-drawer")?.classList.add("hidden");
        if (Progress.isExpanded()) Progress.minimize();

        Object.values(views).forEach(v => v?.classList.add("hidden"));
        views[viewName]?.classList.remove("hidden");
        topActionLinks?.classList.remove("hidden");

        if (viewName === "workspace") {
            setSidebarCollapsed(false, false);
            document.querySelectorAll(".nav-item").forEach(el => el.classList.remove("active"));
            navOverview?.classList.add("active");
            updateBreadcrumbs([{ text: "Data Profiler" }]);
            window.ChartEngine?.syncWorkspaceState();
        } else if (viewName === "analyticsLobby") {
            setSidebarCollapsed(false, false);
            document.querySelectorAll(".nav-item").forEach(el => el.classList.remove("active"));
            navAnalyticsWorkspace?.classList.add("active");
            updateBreadcrumbs([{ text: "Analytics Workspace" }]);
            window.WorkspaceEngine?.syncLobbyState();
        } else if (viewName === "orionLobby") {
            setSidebarCollapsed(false, false);
            document.querySelectorAll(".nav-item").forEach(el => el.classList.remove("active"));
            navOrion?.classList.add("active");
            updateBreadcrumbs([{ text: "Orion" }]);
            window.OrionEngine?.syncLobbyState();
        } else if (viewName === "sentimentLobby") {
            setSidebarCollapsed(false, false);
            document.querySelectorAll(".nav-item").forEach(el => el.classList.remove("active"));
            document.getElementById("nav-sentiment")?.classList.add("active");
            updateBreadcrumbs([{ text: "SentimentIQ" }]);
            window.SentimentEngine?.syncLobbyState();
        } else if (viewName === "dpLobby") {
            setSidebarCollapsed(false, false);
            document.querySelectorAll(".nav-item").forEach(el => el.classList.remove("active"));
            document.getElementById("nav-processing")?.classList.add("active");
            updateBreadcrumbs([{ text: "Data Processing" }]);
            window.DataProcessing?.syncLobbyState();
        } else if (viewName === "dpRoom") {
            setSidebarCollapsed(true, false, true);
            document.querySelectorAll(".nav-item").forEach(el => el.classList.remove("active"));
            document.getElementById("nav-processing")?.classList.add("active");
            const fname = document.getElementById("dp-room-filename")?.textContent || "dataset.csv";
            updateBreadcrumbs([
                { text: "Nexora", viewId: "dpLobby" },
                { text: "Data Processing" },
                { text: fname }
            ]);
        } else if (viewName === "profile") {
            setSidebarCollapsed(true, false);
            updateBreadcrumbs([{ text: "Nexora", viewId: "workspace" }, { text: "Profile" }]);
            loadProfile();
        } else if (viewName === "password") {
            setSidebarCollapsed(true, false);
            updateBreadcrumbs([{ text: "Nexora", viewId: "workspace" }, { text: "Profile", viewId: "profile" }, { text: "Change Password" }]);
        } else if (viewName === "fileManager") {
            setSidebarCollapsed(true, false);
            updateBreadcrumbs([{ text: "Nexora", viewId: "workspace" }, { text: "Files" }]);
            loadFileManager();
        } else if (viewName === "savedInsights") {
            setSidebarCollapsed(true, false);
            updateBreadcrumbs([{ text: "Nexora", viewId: "workspace" }, { text: "Saved Insights" }]);
            loadGlobalInsights();
        } else if (viewName === "myUsage") {
            setSidebarCollapsed(true, false);
            updateBreadcrumbs([{ text: "Nexora", viewId: "workspace" }, { text: "My Usage" }]);
            resetUsageTabUI();
            loadMyUsage();
        } else if (viewName === "adminPanel") {
            setSidebarCollapsed(true, false, true);
            document.querySelectorAll(".nav-item").forEach(el => el.classList.remove("active"));
            navAdminPanel?.classList.add("active");
            updateBreadcrumbs([{ text: "Nexora", viewId: "workspace" }, { text: "Admin Panel" }]);
            window.AdminModule?.loadAdminUsers();
        }
    }

    document.getElementById("btn-notifications")?.addEventListener("click", async (e) => {
        e.stopPropagation();
        const pop = document.getElementById("notif-popover");
        const dot = document.getElementById("notif-red-dot");
        if (!pop) return;

        const opening = pop.classList.contains("hidden");
        pop.classList.toggle("hidden");

        if (opening && dot && !dot.classList.contains("hidden")) {
            dot.classList.add("hidden");
            try { await apiCall("/api/notifications/mark-read", { method: "POST" }); } catch (err) {}
        }
    });

    document.addEventListener("click", (e) => {
        if (!e.target.closest("#notif-wrapper")) {
            document.getElementById("notif-popover")?.classList.add("hidden");
        }
    });

    btnProfile?.addEventListener("click", () => switchView("profile"));
    btnFileManager?.addEventListener("click", () => switchView("fileManager"));
    btnSavedInsights?.addEventListener("click", () => switchView("savedInsights"));
    btnMyUsage?.addEventListener("click", () => switchView("myUsage"));
    navOverview?.addEventListener("click", () => switchView("workspace"));
    navAnalyticsWorkspace?.addEventListener("click", () => switchView("analyticsLobby"));
    document.getElementById("nav-processing")?.addEventListener("click", () => switchView("dpLobby"));
    document.getElementById("nav-sentiment")?.addEventListener("click", () => switchView("sentimentLobby"));
    navOrion?.addEventListener("click", () => switchView("orionLobby"));
    btnChangePassword?.addEventListener("click", () => switchView("password"));
    navAdminPanel?.addEventListener("click", () => switchView("adminPanel"));
    window.switchAppView = switchView;
    document.getElementById("btn-sidebar-collapse")?.addEventListener("click", () => setSidebarCollapsed(true, true));
    document.getElementById("sidebar-nudge")?.addEventListener("click", () => setSidebarCollapsed(false, false));

    // --- 5. LOGIN & FORGOT PASSWORD ---
    if (loginForm) {
        loginForm.addEventListener("submit", async (e) => {
            e.preventDefault();
            const loginBtn = document.getElementById("login-btn");
            const overlay = document.getElementById("auth-transition-overlay");
            const err = document.getElementById("login-error");
            err?.classList.add("hidden");

            setBtnLoading(loginBtn, true, "Verifying...");
            const body = new URLSearchParams({
                username: document.getElementById("username")?.value || "",
                password: document.getElementById("password")?.value || ""
            });
            try {
                const res = await fetch("/login", { method: "POST", body });
                if (res.ok) {
                    if (overlay) { overlay.style.opacity = "1"; overlay.classList.remove("hidden"); }
                    await showDashboard();
                    setTimeout(() => {
                        if (overlay) {
                            overlay.style.opacity = "0";
                            setTimeout(() => overlay.classList.add("hidden"), 300);
                        }
                    }, 350);
                } else if (err) {
                    err.innerText = res.status === 429
                        ? "Too many attempts. Please try again later."
                        : "Incorrect username or password";
                    err.classList.remove("hidden");
                }
            } catch (netErr) {
                if (err) {
                    err.innerText = "Server not reachable. Please try again.";
                    err.classList.remove("hidden");
                }
            } finally {
                setBtnLoading(loginBtn, false);
            }
        });
    }

    function setPwdVisibility(wrap, show) {
        if (!wrap) return;
        const input = wrap.querySelector("input");
        const btn = wrap.querySelector("[data-toggle-pwd]");
        if (!input || !btn) return;
        input.type = show ? "text" : "password";
        btn.querySelector(".icon-eye-open")?.classList.toggle("hidden", !show);
        btn.querySelector(".icon-eye-closed")?.classList.toggle("hidden", show);
        btn.setAttribute("aria-label", show ? "Hide password" : "Show password");
        btn.title = show ? "Hide password" : "Show password";
    }

    document.querySelectorAll(".pwd-input-wrap").forEach(wrap => {
        const input = wrap.querySelector("input");
        const btn = wrap.querySelector("[data-toggle-pwd]");
        if (!input || !btn) return;

        setPwdVisibility(wrap, false);

        btn.addEventListener("click", () => {
            setPwdVisibility(wrap, input.type === "password");
            input.focus();
        });

        wrap.addEventListener("focusout", (e) => {
            if (!e.relatedTarget || !wrap.contains(e.relatedTarget)) {
                setPwdVisibility(wrap, false);
            }
        });
    });

    const forgotModal = document.getElementById("forgot-pwd-modal");
    const forgotForm = document.getElementById("forgot-pwd-form");
    const forgotEmailInput = document.getElementById("forgot-pwd-email");
    const closeForgotModal = () => {
        forgotModal?.classList.add("hidden");
        forgotForm?.reset();
    };

    document.getElementById("forgot-pwd-link")?.addEventListener("click", (e) => {
        e.preventDefault();
        forgotModal?.classList.remove("hidden");
        forgotEmailInput?.focus();
    });
    document.getElementById("close-forgot-pwd-modal")?.addEventListener("click", closeForgotModal);
    document.getElementById("cancel-forgot-pwd")?.addEventListener("click", closeForgotModal);
    forgotModal?.addEventListener("click", (e) => {
        if (e.target === forgotModal) closeForgotModal();
    });

    forgotForm?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const emailVal = forgotEmailInput?.value.trim();
        if (!emailVal) return;
        const submitBtn = document.getElementById("btn-submit-forgot-pwd");
        setBtnLoading(submitBtn, true, "Sending...");
        try {
            const res = await apiCall("/api/forgot-password", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ email: emailVal })
            });
            closeForgotModal();
            showToast(res.message, "success");
        } catch (err) {
            showToast(err.message, "error");
        } finally {
            setBtnLoading(submitBtn, false);
        }
    });

    (async () => {
        const splash = document.getElementById("nexora-splash");
        let afterLogout = false;
        try {
            afterLogout = !!sessionStorage.getItem("nexora_after_logout");
            sessionStorage.removeItem("nexora_after_logout");
        } catch (e) {}
        document.documentElement.classList.remove("skip-splash");

        // Coming back from the logout screen: go straight to the login card (no second splash)
        if (afterLogout) {
            splash?.remove();
            showLogin();
            return;
        }

        const alreadyBooted = sessionStorage.getItem("nexora_booted");
        const minDelay = alreadyBooted ? 1300 : 10300; // first visit: full 10s splash
        const startTs = Date.now();

        try {
            const res = await fetch("/api/me").catch(() => ({ ok: false }));
            if (res.ok) await showDashboard(); else showLogin();
        } catch (e) {
            console.error("Boot failed", e);
            showLogin();
        } finally {
            // Splash must ALWAYS go away, even if something above throws
            const remaining = Math.max(0, minDelay - (Date.now() - startTs));
            setTimeout(() => {
                sessionStorage.setItem("nexora_booted", "1");
                if (splash) {
                    splash.classList.add("splash-fade-out");
                    setTimeout(() => splash.remove(), 460);
                }
            }, remaining);
        }
    })();

    // --- 6. FILE UPLOAD (Using AppCore.Progress) ---
    const dropZone = document.getElementById("drop-zone");
    const dataUpload = document.getElementById("data-upload");
    if (dropZone && dataUpload) {
        dropZone.addEventListener("dragover", (e) => { e.preventDefault(); dropZone.classList.add("dragover"); });
        dropZone.addEventListener("dragleave", () => { dropZone.classList.remove("dragover"); });
        dropZone.addEventListener("drop", (e) => {
            e.preventDefault();
            dropZone.classList.remove("dragover");
            if (e.dataTransfer.files.length) {
                dataUpload.files = e.dataTransfer.files;
                handleFileUpload(e.dataTransfer.files[0]);
            }
        });
        dataUpload.addEventListener("change", (e) => {
            if (e.target.files.length) handleFileUpload(e.target.files[0]);
        });
    }

    async function handleFileUpload(file) {
        if (currentUploadController) currentUploadController.abort();
        currentUploadController = new AbortController();

        const fd = new FormData();
        fd.append("file", file);

        Progress.start("Analyzing Data...", `15% • Uploading ${file.name}...`, 15, `Profiling ${file.name}...`, currentUploadController);

        try {
            const data = await apiCall("/upload", { method: "POST", body: fd, signal: currentUploadController.signal });
            currentUploadController = null;
            activeUploadId = data.upload_id;
            Progress.hide();

            window.ChartEngine?.openSession(data, { filename: data.filename || file.name, isCached: false });
            showToast("Profile Ready", "success");
        } catch (err) {
            if (err.name === "AbortError") return;
            Progress.fail("Upload Failed", err.message || "Error processing file");
            showToast("Error", "error");
        } finally {
            if (dataUpload) dataUpload.value = "";
        }
    }

    // --- 7. FILE MANAGER & LOAD MODAL (Using AppCore.bindFixedDropdown & AppCore.Charts) ---
    async function loadFileManager() {
        try {
            const { uploads } = await apiCall("/api/my-uploads");
            const tbody = document.getElementById("file-list-body");
            tbody.innerHTML = "";

            if (!uploads || !uploads.length) {
                tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; color:var(--text-muted); padding: 2rem;">No files uploaded yet.</td></tr>`;
                return;
            }

            uploads.forEach((u) => {
                const isSharedShortcut = Boolean(u.shared_by);
                const tr = document.createElement("tr");
                const tdName = document.createElement("td");
                tdName.style.fontWeight = "500";
                tdName.innerHTML = `<svg style="vertical-align: middle; margin-right: 8px; color: var(--accent);" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"></path></svg>`;
                tdName.append(document.createTextNode(" " + u.filename));

                if (isSharedShortcut) {
                    const shBadge = document.createElement("span");
                    shBadge.style.cssText = "background:#e0e7ff; color:#4338ca; padding:2px 8px; border-radius:10px; font-size:0.74rem; font-weight:600; margin-left:8px;";
                    shBadge.textContent = `Shared by ${u.shared_by}`;
                    tdName.appendChild(shBadge);
                }

                if (u.is_cleaned) {
                    const badge = document.createElement("span");
                    badge.style.cssText = "background:#dcfce3; color:#15803d; padding:2px 8px; border-radius:10px; font-size:0.75rem; font-weight:600; margin-left:8px;";
                    badge.textContent = "Cleaned";
                    tdName.appendChild(badge);
                }
                
                // NEW: Dedicated Column for Saved Sessions (Inner flex wrapper preserves table-cell border & alignment)
                const tdSessions = document.createElement("td");
                const sessionsWrap = document.createElement("div");
                sessionsWrap.style.cssText = "display: flex; align-items: center; gap: 0.4rem; flex-wrap: wrap;";
                
                let hasAnySession = false;
                if (u.is_cached) {
                    hasAnySession = true;
                    const cBadge = document.createElement("span");
                    cBadge.style.cssText = "background:#eef2ff; color:#4f46e5; padding:2px 8px; border-radius:10px; font-size:0.75rem; font-weight:600;";
                    cBadge.textContent = "Profiler";
                    sessionsWrap.appendChild(cBadge);
                }
                if (u.has_workspace) {
                    hasAnySession = true;
                    const wBadge = document.createElement("span");
                    wBadge.style.cssText = "background:#f0fdf4; color:#15803d; border:1px solid #bbf7d0; padding:2px 8px; border-radius:10px; font-size:0.75rem; font-weight:600;";
                    wBadge.textContent = "Workspace";
                    sessionsWrap.appendChild(wBadge);
                }
                if (u.has_orion) {
                    hasAnySession = true;
                    const oBadge = document.createElement("span");
                    oBadge.style.cssText = "background:#faf5ff; color:#7e22ce; border:1px solid #e9d5ff; padding:2px 8px; border-radius:10px; font-size:0.75rem; font-weight:600;";
                    oBadge.textContent = "Orion";
                    sessionsWrap.appendChild(oBadge);
                }
                if (u.has_sentiment) {
                    hasAnySession = true;
                    const sBadge = document.createElement("span");
                    sBadge.style.cssText = "background:#fff1f2; color:#be123c; border:1px solid #fecdd3; padding:2px 8px; border-radius:10px; font-size:0.75rem; font-weight:600;";
                    sBadge.textContent = "SentimentIQ";
                    sessionsWrap.appendChild(sBadge);
                }
                if (!hasAnySession) {
                    sessionsWrap.innerHTML = `<span style="color: var(--text-muted);">—</span>`;
                }
                tdSessions.appendChild(sessionsWrap);

                const tdDate = document.createElement("td");
                tdDate.textContent = new Date(u.created_at * 1000).toLocaleString();

                const tdUpdated = document.createElement("td");
                const updatedTs = u.processed_at || u.created_at;
                tdUpdated.textContent = new Date(updatedTs * 1000).toLocaleString();

                const tdActions = document.createElement("td");
                tdActions.style.textAlign = "right";

                const dropContainer = document.createElement("div");
                dropContainer.className = "action-dropdown";
                const dropBtn = document.createElement("button");
                dropBtn.className = "action-dropdown-btn";
                dropBtn.innerHTML = "⋮";
                const dropMenu = document.createElement("div");
                dropMenu.className = "action-menu";

                const shareItemHtml = isSharedShortcut
                    ? ""
                    : `<div class="action-item" id="act-share-${esc(u.upload_id)}">Share</div>`;
                const delLabel = isSharedShortcut ? "Remove" : "Delete";

                dropMenu.innerHTML = `
                    <div class="action-item" id="act-load-${esc(u.upload_id)}">Load File ➔</div>
                    <div class="action-item" id="act-prop-${esc(u.upload_id)}">Properties</div>
                    <div class="action-item" id="act-ren-${esc(u.upload_id)}">Rename</div>
                    ${shareItemHtml}
                    <div class="action-item danger" id="act-del-${esc(u.upload_id)}">${delLabel}</div>
                `;

                bindFixedDropdown(dropBtn, dropMenu);
                dropContainer.append(dropBtn, dropMenu);
                tdActions.appendChild(dropContainer);
                
                tr.append(tdName, tdSessions, tdDate, tdUpdated, tdActions);
                tbody.appendChild(tr);

                document.getElementById(`act-load-${u.upload_id}`).onclick = () => {
                    activeUploadId = u.upload_id;
                    window.activeUploadMeta = u;
                    document.getElementById("load-modal").classList.remove("hidden");
                    dropMenu.classList.remove("show");
                };
                
                document.getElementById(`act-prop-${u.upload_id}`).onclick = () => {
                    document.getElementById("prop-val-name").textContent = u.filename;
                    document.getElementById("prop-val-size").textContent = isSharedShortcut ? "0 MB (Shared Reference)" : `${u.size_mb} MB`;
                    document.getElementById("prop-val-date").textContent = new Date(u.created_at * 1000).toLocaleString();
                    document.getElementById("prop-val-state").innerHTML = isSharedShortcut
                        ? `<span style="color:#4338ca; font-weight:600;">Shared by @${esc(u.shared_by)}</span>`
                        : (u.is_cleaned
                            ? `<span style="color:#15803d; font-weight:600;">Cleaned Dataset</span>`
                            : `<span style="color:var(--text-muted);">Original Upload</span>`);
                    document.getElementById("prop-modal").classList.remove("hidden");
                    dropMenu.classList.remove("show");
                };
                
                document.getElementById(`act-ren-${u.upload_id}`).onclick = () => {
                    window.fmTargetFile = u;
                    const extIdx = u.filename.lastIndexOf(".");
                    const nameOnly = extIdx > -1 ? u.filename.substring(0, extIdx) : u.filename;
                    const extOnly = extIdx > -1 ? u.filename.substring(extIdx) : "";
                    
                    document.getElementById("rename-input").value = nameOnly;
                    document.getElementById("rename-ext").textContent = extOnly;
                    document.getElementById("rename-modal").classList.remove("hidden");
                    dropMenu.classList.remove("show");
                };
                
                document.getElementById(`act-share-${u.upload_id}`)?.addEventListener("click", () => {
                    window.fmTargetFile = u;
                    document.getElementById("share-filename-sub").textContent = `Dataset: ${u.filename}`;
                    document.getElementById("share-recipient-input").value = "";

                    const optBox = document.getElementById("share-options-box");
                    const checks = [];
                    if (u.is_cached) checks.push(`<label style="display:flex; align-items:center; gap:0.5rem; cursor:pointer;"><input type="checkbox" id="chk-share-prof" checked> Include Saved Data Profiler Report & Insights</label>`);
                    if (u.has_workspace) checks.push(`<label style="display:flex; align-items:center; gap:0.5rem; cursor:pointer;"><input type="checkbox" id="chk-share-ws" checked> Include Saved Analytics Workspace Charts</label>`);
                    if (u.has_orion) checks.push(`<label style="display:flex; align-items:center; gap:0.5rem; cursor:pointer;"><input type="checkbox" id="chk-share-orion" checked> Include Saved Orion Session</label>`);

                    optBox.innerHTML = checks.length
                        ? `<div style="font-weight:600; color:var(--text-main); margin-bottom:0.5rem;">Include Saved Sessions:</div><div style="display:flex; flex-direction:column; gap:0.45rem;">${checks.join("")}</div>`
                        : `<div style="color:var(--text-muted);">Colleague will receive live access to this dataset across all workspace tools with 0 MB extra storage.</div>`;

                    document.getElementById("share-modal").classList.remove("hidden");
                    dropMenu.classList.remove("show");
                });
                
                document.getElementById(`act-del-${u.upload_id}`).onclick = () => {
                    window.fmConfirmMode = isSharedShortcut ? "remove_shared" : "delete";
                    window.fmTargetFile = u;
                    const titleEl = document.getElementById("del-modal-title");
                    const descEl = document.getElementById("del-modal-desc");
                    const btnEl = document.getElementById("btn-delete-confirm");

                    if (isSharedShortcut) {
                        titleEl.textContent = "Remove Shared File?";
                        descEl.innerHTML = `Remove <strong style="color:var(--text-main);">${esc(u.filename)}</strong> from your File Manager? The original owner's file will not be affected.`;
                        btnEl.textContent = "Yes, Remove";
                    } else {
                        titleEl.textContent = "Delete Dataset?";
                        descEl.innerHTML = `Are you sure you want to permanently delete <strong style="color:var(--text-main);">${esc(u.filename)}</strong>? All associated charts, sessions, and shared accesses will be removed.`;
                        btnEl.textContent = "Yes, Delete Permanently";
                    }
                    document.getElementById("delete-modal").classList.remove("hidden");
                    dropMenu.classList.remove("show");
                };
            });
        } catch (err) { console.error("File manager load error", err); }
    }

    async function loadSharedAccess() {
        const tbody = document.getElementById("shared-access-tbody");
        if (!tbody) return;
        try {
            const { shares } = await apiCall("/api/my-shares");
            tbody.innerHTML = "";
            if (!shares || !shares.length) {
                tbody.innerHTML = `<tr><td colspan="4" style="text-align:center; color:var(--text-muted); padding: 2.5rem;">You haven't shared any datasets yet. Use the ⋮ menu in File List &rarr; Share.</td></tr>`;
                return;
            }
            shares.forEach((s) => {
                const fullName = [s.first_name, s.last_name].filter(Boolean).join(" ") || s.recipient_username;
                const tr = document.createElement("tr");
                tr.innerHTML = `
                    <td style="font-weight: 600; color: var(--text-main);">${esc(s.original_filename || s.shared_filename)}</td>
                    <td>
                        <div style="font-weight: 600;">${esc(fullName)}</div>
                        <div style="font-size: 0.8rem; color: var(--text-muted);">@${esc(s.recipient_username)} • ${esc(s.email || "")}</div>
                    </td>
                    <td>${new Date(s.shared_at * 1000).toLocaleString()}</td>
                    <td style="text-align: right;">
                        <button class="btn-secondary text-danger" style="padding: 0.38rem 0.85rem; font-size: 0.82rem;" data-revoke="${esc(s.shared_upload_id)}" data-rec="${esc(fullName)}">Revoke Access</button>
                    </td>
                `;
                tbody.appendChild(tr);
            });

            tbody.querySelectorAll("[data-revoke]").forEach(btn => {
                btn.onclick = () => {
                    window.fmConfirmMode = "revoke";
                    window.fmRevokeTarget = { id: btn.dataset.revoke, recipient: btn.dataset.rec };
                    document.getElementById("del-modal-title").textContent = "Revoke Shared Access?";
                    document.getElementById("del-modal-desc").innerHTML = `Revoke access for <strong style="color:var(--text-main);">${esc(btn.dataset.rec)}</strong>? Their shared dataset and any charts/sessions they created on it will be permanently removed.`;
                    document.getElementById("btn-delete-confirm").textContent = "Yes, Revoke Access";
                    document.getElementById("delete-modal").classList.remove("hidden");
                };
            });
        } catch (err) { console.error("Failed to load shared access", err); }
    }

    // ==========================================
    // GLOBAL MODAL LISTENERS (Bound once)
    // ==========================================
    document.getElementById("btn-share-confirm")?.addEventListener("click", async () => {
        const u = window.fmTargetFile;
        if (!u) return;
        const recipient = document.getElementById("share-recipient-input").value.trim();
        if (!recipient) return showToast("Please enter colleague's email or User ID", "error");

        const btn = document.getElementById("btn-share-confirm");
        setBtnLoading(btn, true, "Sharing...");
        try {
            const res = await apiCall("/api/share", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    upload_id: u.upload_id,
                    recipient,
                    include_profiler: Boolean(document.getElementById("chk-share-prof")?.checked),
                    include_workspace: Boolean(document.getElementById("chk-share-ws")?.checked),
                    include_orion: Boolean(document.getElementById("chk-share-orion")?.checked)
                })
            });
            showToast(res.message, "success");
            document.getElementById("share-modal").classList.add("hidden");
        } catch (err) {
            showToast(err.message, "error");
        } finally {
            setBtnLoading(btn, false);
        }
    });

    document.getElementById("btn-rename-confirm")?.addEventListener("click", async () => {
        const u = window.fmTargetFile;
        if (!u) return;
        const newBase = document.getElementById("rename-input").value.trim();
        const ext = document.getElementById("rename-ext").textContent;
        if (!newBase) return showToast("Filename cannot be empty", "error");
        
        const newFullName = newBase + ext;
        if (newFullName === u.filename) {
            document.getElementById("rename-modal").classList.add("hidden");
            return;
        }

        const btn = document.getElementById("btn-rename-confirm");
        setBtnLoading(btn, true, "Saving...");
        try {
            await apiCall("/api/rename", {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ upload_id: u.upload_id, new_name: newFullName })
            });
            showToast("Renamed", "success");
            document.getElementById("rename-modal").classList.add("hidden");
            loadFileManager();
        } catch (err) {
            showToast(err.message, "error");
        } finally {
            setBtnLoading(btn, false);
        }
    });

    document.getElementById("btn-delete-confirm")?.addEventListener("click", async () => {
        const mode = window.fmConfirmMode || "delete";
        const btn = document.getElementById("btn-delete-confirm");

        if (mode === "revoke") {
            const rev = window.fmRevokeTarget;
            if (!rev) return;
            setBtnLoading(btn, true, "Revoking...");
            try {
                const res = await apiCall(`/api/share/${rev.id}`, { method: "DELETE" });
                showToast(res.message, "success");
                document.getElementById("delete-modal").classList.add("hidden");
                loadSharedAccess();
            } catch (err) {
                showToast(err.message, "error");
            } finally {
                setBtnLoading(btn, false);
            }
            return;
        }

        const u = window.fmTargetFile;
        if (!u) return;
        setBtnLoading(btn, true, mode === "remove_shared" ? "Removing..." : "Deleting...");
        try {
            await apiCall("/api/purge", {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ upload_id: u.upload_id })
            });
            showToast(mode === "remove_shared" ? "Removed" : "Deleted", "success");
            document.getElementById("delete-modal").classList.add("hidden");
            loadFileManager();
        } catch (err) {
            showToast(err.message, "error");
        } finally {
            setBtnLoading(btn, false);
        }
    });

    document.getElementById("close-load-modal")?.addEventListener("click", () => {
        document.getElementById("load-modal").classList.add("hidden");
    });

    window.loadToFeature = async (featureName) => {
        document.getElementById("load-modal").classList.add("hidden");

        if (featureName === "workspace") {
            const meta = window.activeUploadMeta || {};
            if (window.ChartEngine?.hasUnsavedSession() && window.ChartEngine.getActiveUploadId() !== activeUploadId) {
                switchView("workspace");
                showToast("Active session in progress close to continue.", "error");
                return;
            }

            switchView("workspace");

            if (!meta.is_cached) {
                showToast("Recomputing Profile...", "info");
                Progress.start("Recomputing Data Profile...", `25% • Reading ${meta.filename || "dataset"}...`, 25, "Computing charts & anomalies...");
            }

            try {
                const data = await apiCall(`/api/uploads/${activeUploadId}/profile`);
                Progress.hide();

                window.ChartEngine?.openSession(data, {
                    uploadId: activeUploadId,
                    filename: meta.filename || data.filename || "dataset.csv",
                    isCached: Boolean(meta.is_cached || data.source === "cache"),
                    isCleaned: Boolean(meta.is_cleaned)
                });
                showToast("File loaded", "success");
            } catch (err) {
                Progress.hide();
                showToast("Error", "error");
            }
        } else if (featureName === "analytics") {
            const meta = window.activeUploadMeta || {};
            if (window.WorkspaceEngine?.hasUnsavedSession() && window.WorkspaceEngine.getActiveUploadId() !== activeUploadId) {
                switchView("analyticsLobby");
                showToast("Active workspace session in progress. Close or save it first.", "error");
                return;
            }
            await window.WorkspaceEngine?.openDataset(activeUploadId, meta);
        } else if (featureName === "orion") {
            const meta = window.activeUploadMeta || {};
            if (window.OrionEngine?.hasUnsavedSession() && window.OrionEngine.getActiveUploadId() !== activeUploadId) {
                switchView("orionLobby");
                showToast("Active Orion session in progress. Close or save it first.", "error");
                return;
            }
            await window.OrionEngine?.openDataset(activeUploadId, meta);
        } else if (featureName === "processing") {
            const meta = window.activeUploadMeta || {};
            if (window.DataProcessing?.hasUnsavedSession() && window.DataProcessing.getActiveUploadId() !== activeUploadId) {
                switchView("dpLobby");
                showToast("Active session in progress. Close or save it first.", "error");
                return;
            }
            await window.DataProcessing?.openDataset(activeUploadId, meta);
        } else if (featureName === "sentiment") {
            const meta = window.activeUploadMeta || {};
            if (window.SentimentEngine?.hasUnsavedSession() && window.SentimentEngine.getActiveUploadId() !== activeUploadId) {
                switchView("sentimentLobby");
                showToast("Active SentimentIQ session in progress. Close or save it first.", "error");
                return;
            }
            await window.SentimentEngine?.openDataset(activeUploadId, meta);
        } else {
            showToast("Coming Soon", "info");
        }
    };

    const btnViewFiles = document.getElementById("btn-view-files");
    const btnViewShared = document.getElementById("btn-view-shared");
    const btnViewStorage = document.getElementById("btn-view-storage");
    const secFileList = document.getElementById("section-file-list");
    const secSharedAccess = document.getElementById("section-shared-access");
    const secStorage = document.getElementById("section-storage");

    function switchFileManagerTab(activeBtn, activeSec) {
        [btnViewFiles, btnViewShared, btnViewStorage].forEach(b => b?.classList.remove("active"));
        [secFileList, secSharedAccess, secStorage].forEach(s => s?.classList.add("hidden-section"));
        activeBtn?.classList.add("active");
        activeSec?.classList.remove("hidden-section");
    }

    if (btnViewFiles && btnViewStorage) {
        btnViewFiles.onclick = () => {
            switchFileManagerTab(btnViewFiles, secFileList);
            loadFileManager();
        };
        btnViewShared?.addEventListener("click", () => {
            switchFileManagerTab(btnViewShared, secSharedAccess);
            loadSharedAccess();
        });
        btnViewStorage.onclick = async () => {
            switchFileManagerTab(btnViewStorage, secStorage);
            try {
                const st = await apiCall("/api/storage");
                const percent = Math.min(st.percent_used, 100);
                const usedMB = (st.used_gb * 1024).toFixed(2);
                document.getElementById("ui-storage-text").innerHTML = `<span style="color: var(--text-main); font-weight: 700;">${usedMB} MB</span> / ${st.quota_gb} GB`;
                document.getElementById("ui-used-percent").innerText = percent.toFixed(1);

                const chartColor = percent > 80 ? "#ef4444" : (percent > 50 ? "#f59e0b" : "#10b981");
                Charts.render("storageDoughnut", {
                    type: "doughnut",
                    data: { labels: ["Used", "Free"], datasets: [{ data: [percent, 100 - percent], backgroundColor: [chartColor, "#e2e8f0"], borderWidth: 0, cutout: "82%" }] },
                    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { enabled: false } }, animation: { animateScale: true } }
                });
            } catch (err) {}
        };
    }

    // --- 8. PASSWORD CHANGE ---
    const pwdForm = document.getElementById("change-password-form");
    const pwdAlert = document.getElementById("pwd-alert");

    function showPwdAlert(kind, text) {
        pwdAlert.classList.remove("hidden");
        pwdAlert.style.backgroundColor = kind === "ok" ? "#dcfce3" : "#fee2e2";
        pwdAlert.style.color = kind === "ok" ? "#15803d" : "#b91c1c";
        pwdAlert.textContent = text;
    }

    if (pwdForm) {
        pwdForm.addEventListener("submit", async (e) => {
            e.preventDefault();
            const old_password = document.getElementById("pwd-old").value;
            const new_password = document.getElementById("pwd-new").value;
            const confirm_password = document.getElementById("pwd-confirm").value;
            if (new_password !== confirm_password) return showPwdAlert("err", "New passwords do not match");

            try {
                await apiCall("/api/change-password", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ old_password, new_password, confirm_password })
                });
                showPwdAlert("ok", "Password Changed");
                setTimeout(() => showPwdAlert("ok", "Logging you out..."), 1000);
                setTimeout(() => window.location.reload(), 2200);
            } catch (err) {
                showPwdAlert("err", err.message || "Could not change password");
            }
        });
    }

    // --- 9. MY AI USAGE (Using AppCore.Charts) ---
    const btnToggleToday = document.getElementById("btn-toggle-today");
    const btnToggleTrend = document.getElementById("btn-toggle-trend");
    const btnToggleActivity = document.getElementById("btn-toggle-activity");
    const usageKpiCards = document.getElementById("usage-kpi-cards");
    const secUsageChart = document.getElementById("usage-chart-section");
    const secUsageTable = document.getElementById("usage-table-section");
    const monthNavHeader = document.getElementById("month-nav-header");
    const FEATURE_LABELS = { orion_story: "Orion: Executive Summary", orion_nl_query: "Orion (AI)", sentiment_iq: "SentimentIQ" };
    let trendState = { period: "month", offset: 0 };

    async function loadMyUsage() {
        try {
            const data = await apiCall("/api/my-usage");
            usageState = { used: data.used_today, quota: data.daily_quota };
            document.getElementById("ui-token-used").innerText = data.used_today;
            document.getElementById("ui-token-limit").innerText = data.daily_quota;
            document.getElementById("ui-total-datasets").innerText = data.total_datasets;
            document.getElementById("ui-saved-insights").innerText = data.saved_insights;
            if (btnToggleToday?.classList.contains("active")) renderUsageChart("doughnut");
        } catch (e) {}
    }

    async function renderUsageChart(type) {
        const reqId = ++chartReq;
        if (type === "doughnut") {
            monthNavHeader?.classList.add("hidden");
            Charts.render("usageChart", {
                type: "doughnut",
                data: {
                    labels: ["Used Queries", "Remaining Limit"],
                    datasets: [{
                        data: [usageState.used, Math.max(0, usageState.quota - usageState.used)],
                        backgroundColor: ["#4f46e5", "#e2e8f0"],
                        borderWidth: 0, cutout: "80%"
                    }]
                },
                options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: "right" } } }
            });
        } else {
            monthNavHeader?.classList.remove("hidden");
            const btnNext = document.getElementById("btn-next-month");
            if (btnNext) btnNext.disabled = trendState.offset >= 0;

            // Pehle purana Doughnut chart turant hatao taaki kabhi screen par na atke
            Charts.render("usageChart", {
                type: "line",
                data: { labels: [], datasets: [{ label: "AI Queries", data: [] }] },
                options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } }
            });

            try {
                const trend = await apiCall(`/api/my-usage/trend?period=${trendState.period}&offset=${trendState.offset}`);
                if (reqId !== chartReq) return;
                document.getElementById("chart-month-label").innerText = trend.period_label || "Trend";

                Charts.render("usageChart", {
                    type: "line",
                    data: {
                        labels: trend.labels,
                        datasets: [{
                            label: "AI Queries",
                            data: trend.data,
                            borderColor: "#4f46e5",
                            backgroundColor: "rgba(79, 70, 229, 0.1)",
                            tension: 0.4,
                            fill: true
                        }]
                    },
                    options: {
                        responsive: true,
                        maintainAspectRatio: false,
                        plugins: { legend: { position: "top" } },
                        scales: {
                            x: {
                                ticks: {
                                    autoSkip: false,
                                    maxRotation: trendState.period === "month" ? 45 : 0,
                                    minRotation: trendState.period === "month" ? 45 : 0
                                }
                            },
                            y: { beginAtZero: true, suggestedMax: 5, ticks: { precision: 0, stepSize: 1 } }
                        }
                    }
                });
            } catch (err) {
                document.getElementById("chart-month-label").innerText = "Restart server to load trend";
                showToast(err.message || "Failed to load usage trend", "error");
            }
        }
    }

    document.querySelectorAll("#usage-trend-period-group [data-tperiod]").forEach(btn => {
        btn.addEventListener("click", () => {
            document.querySelectorAll("#usage-trend-period-group [data-tperiod]").forEach(b => b.classList.remove("active"));
            btn.classList.add("active");
            trendState = { period: btn.dataset.tperiod, offset: 0 };
            renderUsageChart("line");
        });
    });

    document.getElementById("btn-prev-month")?.addEventListener("click", () => {
        trendState.offset -= 1;
        renderUsageChart("line");
    });
    document.getElementById("btn-next-month")?.addEventListener("click", () => {
        if (trendState.offset < 0) {
            trendState.offset += 1;
            renderUsageChart("line");
        }
    });

    // --- 10. SAVED INSIGHTS (3-COLUMN TABLE + TOOL TOGGLES + INLINE EDIT + PAGINATION) ---
    let globalInsightsCache = [];
    let insightsSearchQuery = "";
    let insModalState = { uploadId: null, filename: "", activeTool: "", page: 1, editingId: null };

    function normalizeInsightTool(rawChartType) {
        const legacyProfilerTabs = new Set([
            "High-Level Observations", "Metrics & Distributions",
            "Segments & Groups", "Timeline Trends", "Text Analysis & Sentiment"
        ]);
        const parts = String(rawChartType || "Data Profiler").split(" • ");
        let tool = parts[0].trim();
        let context = parts.slice(1).join(" • ").trim();

        if (legacyProfilerTabs.has(tool)) {
            context = context ? `${tool} • ${context}` : "";
            tool = "Data Profiler";
        }
        return { tool, context };
    }

    function formatInsightDateTime(epochSec) {
        const d = new Date(epochSec * 1000);
        const dd = String(d.getDate()).padStart(2, "0");
        const mm = String(d.getMonth() + 1).padStart(2, "0");
        const yyyy = d.getFullYear();
        const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        return `${dd}-${mm}-${yyyy}, ${time}`;
    }

    async function loadGlobalInsights() {
        try {
            const res = await apiCall("/api/insights/all");
            globalInsightsCache = (res.insights || []).map(it => ({
                ...it,
                ...normalizeInsightTool(it.chart_type)
            }));
            renderInsightsDatasetTable();
        } catch (err) {
            showToast("Failed to load insights", "error");
        }
    }

    function renderInsightsDatasetTable() {
        const tbody = document.getElementById("insights-dataset-tbody");
        if (!tbody) return;

        const q = insightsSearchQuery.trim().toLowerCase();
        const filtered = q
            ? globalInsightsCache.filter(it =>
                it.filename.toLowerCase().includes(q) ||
                it.note.toLowerCase().includes(q) ||
                it.tool.toLowerCase().includes(q)
            )
            : globalInsightsCache;

        if (!filtered.length) {
            tbody.innerHTML = `<tr><td colspan="3" style="text-align:center; padding:3rem; color:var(--text-muted);">No saved insights found.</td></tr>`;
            return;
        }

        const byDataset = new Map();
        filtered.forEach(it => {
            if (!byDataset.has(it.upload_id)) {
                byDataset.set(it.upload_id, {
                    upload_id: it.upload_id,
                    filename: it.filename,
                    latest_at: it.created_at,
                    total_notes: 1
                });
            } else {
                const entry = byDataset.get(it.upload_id);
                entry.total_notes += 1;
                if (it.created_at > entry.latest_at) entry.latest_at = it.created_at;
            }
        });

        tbody.innerHTML = "";
        byDataset.forEach(ds => {
            const tr = document.createElement("tr");
            tr.style.cursor = "pointer";
            tr.title = "Click to open tool-wise insights";
            tr.innerHTML = `
                <td style="font-weight: 600; color: var(--text-main);">
                    <svg style="vertical-align: middle; margin-right: 8px; color: var(--accent);" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"></path></svg>
                    ${esc(ds.filename)}
                </td>
                <td style="color: var(--text-muted);">${formatInsightDateTime(ds.latest_at)}</td>
                <td style="text-align: right; font-weight: 700; color: var(--accent);">${ds.total_notes} Note${ds.total_notes > 1 ? "s" : ""} &nbsp;›</td>
            `;
            tr.onclick = () => openInsightsDetailModal(ds.upload_id, ds.filename);
            tbody.appendChild(tr);
        });
    }

    const INSIGHT_TOOL_ORDER = ["Data Profiler", "Analytics Workspace", "Data Processing", "Orion AI", "SentimentIQ"];

    function getSortedInsightTools(dsNotes) {
        const counts = {};
        dsNotes.forEach(it => { counts[it.tool] = (counts[it.tool] || 0) + 1; });
        const tools = Object.keys(counts).sort((a, b) => {
            const ia = INSIGHT_TOOL_ORDER.indexOf(a);
            const ib = INSIGHT_TOOL_ORDER.indexOf(b);
            return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
        });
        return { tools, counts };
    }

    function openInsightsDetailModal(uploadId, filename) {
        const dsNotes = globalInsightsCache.filter(it => it.upload_id === uploadId);
        const { tools } = getSortedInsightTools(dsNotes);
        insModalState = {
            uploadId,
            filename,
            activeTool: tools[0] || "Data Profiler",
            page: 1,
            editingId: null
        };
        document.getElementById("ins-modal-title").textContent = filename;
        document.getElementById("insights-detail-modal")?.classList.remove("hidden");
        renderInsightsToolToggles();
        renderInsightsModalNotes();
    }

    function renderInsightsToolToggles() {
        const toggleBar = document.getElementById("ins-tool-toggles");
        if (!toggleBar) return;

        const dsNotes = globalInsightsCache.filter(it => it.upload_id === insModalState.uploadId);
        const { tools, counts } = getSortedInsightTools(dsNotes);

        if (!tools.includes(insModalState.activeTool)) {
            insModalState.activeTool = tools[0] || "";
        }

        document.getElementById("ins-modal-subtitle").textContent =
            `Total Note${dsNotes.length > 1 ? "s" : ""} across ${tools.length} Tool${tools.length > 1 ? "s" : ""}`;

        toggleBar.innerHTML = tools.map(t => `
            <button type="button" class="fm-toggle-btn ${t === insModalState.activeTool ? "active" : ""}" data-ins-tool="${esc(t)}" style="padding: 0.48rem 1.15rem;">
                ${esc(t)} (${counts[t]})
            </button>
        `).join("");

        toggleBar.querySelectorAll("[data-ins-tool]").forEach(btn => {
            btn.onclick = () => {
                insModalState.activeTool = btn.dataset.insTool;
                insModalState.page = 1;
                insModalState.editingId = null;
                renderInsightsToolToggles();
                renderInsightsModalNotes();
            };
        });
    }

    function renderInsightsModalNotes() {
        const listEl = document.getElementById("ins-modal-notes-list");
        const pageInfo = document.getElementById("ins-page-info");
        const btnPrev = document.getElementById("btn-ins-prev");
        const btnNext = document.getElementById("btn-ins-next");
        if (!listEl) return;

        const toolNotes = globalInsightsCache.filter(it =>
            it.upload_id === insModalState.uploadId && it.tool === insModalState.activeTool
        );

        if (!toolNotes.length) {
            listEl.innerHTML = `<div style="text-align:center; padding:2.5rem; color:var(--text-muted); font-size:0.9rem;">No notes recorded for this tool.</div>`;
            if (pageInfo) pageInfo.textContent = "0 notes";
            if (btnPrev) btnPrev.disabled = true;
            if (btnNext) btnNext.disabled = true;
            return;
        }

        const pageSize = 7;
        const totalPages = Math.ceil(toolNotes.length / pageSize);
        insModalState.page = Math.max(1, Math.min(insModalState.page, totalPages));
        const slice = toolNotes.slice((insModalState.page - 1) * pageSize, insModalState.page * pageSize);

        listEl.innerHTML = slice.map(it => {
            const isEditing = String(insModalState.editingId) === String(it.id);
            const isLong = String(it.note || "").length > 130;
            const contextTagHtml = it.context
                ? `<span style="display:inline-block; background:#e0e7ff; color:#4338ca; padding:2px 8px; border-radius:6px; font-size:0.72rem; font-weight:700; margin-bottom:0.35rem;">${esc(it.context)}</span>`
                : "";

            if (isEditing) {
                return `
                    <div id="edit-ins-card-${it.id}" style="padding:0.75rem 1rem; background:#ffffff; border:1.5px solid var(--accent); border-radius:10px; display:flex; flex-direction:column; gap:0.5rem; flex-shrink:0;">
                        ${contextTagHtml}
                        <textarea id="edit-ins-input-${it.id}" rows="2" style="width:100%; height:64px; padding:0.55rem 0.7rem; border:1px solid var(--border); border-radius:8px; font-size:0.88rem; line-height:1.4; resize:none; overflow-y:auto; outline:none;">${esc(it.note)}</textarea>
                        <div style="display:flex; justify-content:flex-end; gap:0.5rem;">
                            <button type="button" class="btn-secondary" data-cancel-ins="${it.id}" style="padding:0.3rem 0.8rem; font-size:0.8rem;">Cancel</button>
                            <button type="button" class="btn-primary" data-save-ins="${it.id}" style="width:auto; padding:0.3rem 0.95rem; font-size:0.8rem;">Save Note</button>
                        </div>
                    </div>
                `;
            }

            return `
                <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:1.25rem; padding:0.9rem 1.15rem; background:#f8fafc; border:1px solid var(--border); border-radius:10px;">
                    <div class="ins-note-wrap ${isLong ? "is-truncated" : ""}">
                        ${contextTagHtml}
                        <div class="ins-note-preview">${esc(it.note)}</div>
                        ${isLong ? `<div style="font-size:0.74rem; color:var(--accent); font-weight:600; margin-top:0.25rem; cursor:help;">Hover to read full note</div><div class="ins-hover-popover">${esc(it.note)}</div>` : ""}
                    </div>
                    <div style="display:flex; align-items:center; gap:0.6rem; flex-shrink:0;">
                        <span style="font-size:0.76rem; color:var(--text-muted);">${formatInsightDateTime(it.created_at)}</span>
                        <button type="button" class="btn-icon" data-edit-ins="${it.id}" style="color:var(--accent); padding:4px;" title="Edit Note">
                            <svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931z"></path></svg>
                        </button>
                        <button type="button" class="btn-icon" data-del-ins="${it.id}" style="color:var(--danger); padding:4px;" title="Delete Note">
                            <svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"></path></svg>
                        </button>
                    </div>
                </div>
            `;
        }).join("");

        listEl.querySelectorAll("[data-edit-ins]").forEach(btn => {
            btn.onclick = () => {
                insModalState.editingId = btn.dataset.editIns;
                renderInsightsModalNotes();
                const ta = document.getElementById(`edit-ins-input-${btn.dataset.editIns}`);
                ta?.focus();
                document.getElementById(`edit-ins-card-${btn.dataset.editIns}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
            };
        });

        listEl.querySelectorAll("[data-cancel-ins]").forEach(btn => {
            btn.onclick = () => {
                insModalState.editingId = null;
                renderInsightsModalNotes();
            };
        });

        listEl.querySelectorAll("[data-save-ins]").forEach(btn => {
            btn.onclick = async () => {
                const id = btn.dataset.saveIns;
                const newNote = document.getElementById(`edit-ins-input-${id}`)?.value.trim();
                if (!newNote) return showToast("Note cannot be empty", "error");
                setBtnLoading(btn, true, "Saving...");
                try {
                    await apiCall(`/api/insight/${id}`, {
                        method: "PUT",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ note: newNote })
                    });
                    const target = globalInsightsCache.find(x => String(x.id) === String(id));
                    if (target) {
                        target.note = newNote;
                        target.created_at = Math.floor(Date.now() / 1000);
                    }
                    insModalState.editingId = null;
                    renderInsightsModalNotes();
                    renderInsightsDatasetTable();
                    showToast("Saved", "success");
                } catch (err) {
                    showToast(err.message, "error");
                } finally {
                    setBtnLoading(btn, false);
                }
            };
        });

        listEl.querySelectorAll("[data-del-ins]").forEach(btn => {
            btn.onclick = async () => {
                const id = btn.dataset.delIns;
                try {
                    await apiCall(`/api/insight/${id}`, { method: "DELETE" });
                    globalInsightsCache = globalInsightsCache.filter(x => String(x.id) !== String(id));
                    showToast("Deleted", "success");
                    const remaining = globalInsightsCache.filter(x => x.upload_id === insModalState.uploadId);
                    if (!remaining.length) {
                        document.getElementById("insights-detail-modal")?.classList.add("hidden");
                    } else {
                        renderInsightsToolToggles();
                        renderInsightsModalNotes();
                    }
                    renderInsightsDatasetTable();
                } catch (err) { showToast(err.message, "error"); }
            };
        });

        if (pageInfo) pageInfo.textContent = `Page ${insModalState.page} of ${totalPages} (${toolNotes.length} note${toolNotes.length > 1 ? "s" : ""})`;
        if (btnPrev) btnPrev.disabled = insModalState.page <= 1;
        if (btnNext) btnNext.disabled = insModalState.page >= totalPages;
    }

    document.getElementById("insights-search-input")?.addEventListener("input", (e) => {
        insightsSearchQuery = e.target.value;
        renderInsightsDatasetTable();
    });
    document.getElementById("btn-close-ins-modal")?.addEventListener("click", () => {
        insModalState.editingId = null;
        document.getElementById("insights-detail-modal")?.classList.add("hidden");
    });
    document.getElementById("btn-ins-prev")?.addEventListener("click", () => {
        if (insModalState.page > 1) { insModalState.page--; renderInsightsModalNotes(); }
    });
    document.getElementById("btn-ins-next")?.addEventListener("click", () => {
        insModalState.page++; renderInsightsModalNotes();
    });

    async function loadActivityLog() {
        try {
            const { activity } = await apiCall("/api/my-usage/activity");
            const tbody = document.getElementById("usage-activity-body");
            tbody.replaceChildren();
            if (!activity.length) {
                tbody.innerHTML = `<tr><td colspan="4" style="text-align:center;color:var(--text-muted);padding:3rem;">No AI activity recorded yet.</td></tr>`;
                return;
            }
            activity.forEach(a => {
                const tr = document.createElement("tr");

                const tdTime = document.createElement("td");
                tdTime.textContent = new Date(a.timestamp).toLocaleString();

                const tdFeat = document.createElement("td");
                tdFeat.textContent = FEATURE_LABELS[a.feature_used] || a.feature_used;

                const tdFile = document.createElement("td");
                if (a.filename) {
                    tdFile.textContent = a.filename;
                } else {
                    tdFile.innerHTML = `<span style="display:inline-block; background:#ffe4e6; color:#e11d48; border:1px solid #fda4af; padding:2px 10px; border-radius:10px; font-size:0.78rem; font-weight:700;">Deleted</span>`;
                }

                const tdStatus = document.createElement("td");
                tdStatus.textContent = a.status;

                tr.append(tdTime, tdFeat, tdFile, tdStatus);
                tbody.appendChild(tr);
            });
        } catch (e) {}
    }

    function resetUsageTabUI() {
        [btnToggleToday, btnToggleTrend, btnToggleActivity].forEach(b => b?.classList.remove("active"));
        btnToggleToday?.classList.add("active");
        usageKpiCards?.classList.remove("hidden");
        trendState = { period: "month", offset: 0 };
        document.querySelectorAll("#usage-trend-period-group [data-tperiod]").forEach(b => {
            b.classList.toggle("active", b.dataset.tperiod === "month");
        });
        fadeSwitchSection(secUsageTable, secUsageChart);
    }

    function switchUsageTab(activeBtn) {
        [btnToggleToday, btnToggleTrend, btnToggleActivity].forEach(btn => btn?.classList.remove("active"));
        activeBtn.classList.add("active");
        const isToday = activeBtn === btnToggleToday;
        usageKpiCards?.classList.toggle("hidden", !isToday);

        if (activeBtn === btnToggleActivity) {
            fadeSwitchSection(secUsageChart, secUsageTable, loadActivityLog);
        } else {
            fadeSwitchSection(secUsageTable, secUsageChart);
            renderUsageChart(isToday ? "doughnut" : "line");
        }
    }

    btnToggleToday?.addEventListener("click", () => switchUsageTab(btnToggleToday));
    btnToggleTrend?.addEventListener("click", () => switchUsageTab(btnToggleTrend));
    btnToggleActivity?.addEventListener("click", () => switchUsageTab(btnToggleActivity));
});
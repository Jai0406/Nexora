/**
 * admin.js — Enterprise Admin Governance (4 Pillars: Users, Usage & Export, Storage, AI Access)
 */
window.AdminModule = (function () {
    "use strict";

    const { esc, showToast, setBtnLoading, apiCall, formatToDDMMYYYY, downloadApiBlob, Charts } = window.AppCore;

    let adminUsersCache = [];
    let adminUsageCache = [];
    let currentUsageFilter = { period: "today", start_date: "", end_date: "", employee: "all" };
    const ORG_KEYS = ["first_name", "last_name", "employee_id", "designation", "department", "team", "manager_name", "employment_type", "date_of_joining", "work_location"];

    async function loadAdminUsers() {
        const usersTbody = document.getElementById("admin-users-tbody");
        const aiTbody = document.getElementById("admin-ai-control-tbody");
        try {
            const data = await apiCall("/api/admin/users");
            adminUsersCache = data.users || [];

            const empSelect = document.getElementById("filter-employee-select"); // FIX: ID match karna jaroori hai
            if (empSelect) {
                const currentVal = empSelect.value;
                // Pehle poora khali karo, fir insert karo
                empSelect.innerHTML = `<option value="all">All Users</option>`; 
                adminUsersCache.forEach(u => {
                    const fullName = [u.first_name, u.last_name].filter(Boolean).join(" ") || u.username;
                    const opt = document.createElement("option");
                    opt.value = u.username;
                    opt.textContent = `${fullName} (@${u.username})`;
                    empSelect.appendChild(opt);
                });
                empSelect.value = currentVal && currentVal !== "all" ? currentVal : "all";
            }

            if (usersTbody) {
                usersTbody.innerHTML = "";
                if (!adminUsersCache.length) {
                    usersTbody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding: 2.5rem; color: var(--text-muted);">No analyst accounts found. Add your first analyst above!</td></tr>`;
                } else {
                    adminUsersCache.forEach(u => {
                        const tr = document.createElement("tr");
                        const fullName = [u.first_name, u.last_name].filter(Boolean).join(" ") || u.username;
                        const deptRole = [u.designation, u.department].filter(Boolean).join(" • ") || "Unassigned";
                        const mgrLoc = [u.manager_name ? `Mgr: ${u.manager_name}` : "", u.work_location].filter(Boolean).join(" • ") || "—";

                        tr.innerHTML = `
                            <td>
                                <div style="font-weight:600; color:var(--text-main);">${esc(fullName)}</div>
                                <div style="font-size:0.82rem; color:var(--text-muted);">@${esc(u.username)} • ${esc(u.email || "")}</div>
                            </td>
                            <td><span style="font-family:monospace; font-weight:600;">${esc(u.employee_id || "—")}</span></td>
                            <td>${esc(deptRole)}</td>
                            <td>${esc(mgrLoc)}</td>
                            <td style="text-align:right; display:flex; gap:0.5rem; justify-content:flex-end;">
                                <button class="btn-secondary" style="padding:0.4rem 0.75rem; font-size:0.82rem;" data-profile="${esc(u.username)}">Details / Edit Org</button>
                                <button class="btn-secondary text-danger" style="padding:0.4rem 0.75rem; font-size:0.82rem;" data-del="${esc(u.username)}">Delete</button>
                            </td>
                        `;
                        usersTbody.appendChild(tr);
                    });

                    usersTbody.querySelectorAll("[data-profile]").forEach(btn => {
                        btn.onclick = () => openDetailsModal(btn.dataset.profile);
                    });
                    usersTbody.querySelectorAll("[data-del]").forEach(btn => {
                        btn.onclick = async () => {
                            const uname = btn.dataset.del;
                            if (!confirm(`Permanently delete analyst '${uname}' and all their uploaded datasets?`)) return;
                            try {
                                const res = await apiCall(`/api/admin/user/${uname}`, { method: "DELETE" });
                                showToast(res.message, "success");
                                loadAdminUsers();
                            } catch (err) { showToast(err.message, "error"); }
                        };
                    });
                }
            }

            if (aiTbody) {
                aiTbody.innerHTML = "";
                if (!adminUsersCache.length) {
                    aiTbody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding: 2.5rem; color: var(--text-muted);">No analysts available.</td></tr>`;
                } else {
                    adminUsersCache.forEach(u => {
                        const tr = document.createElement("tr");
                        const fullName = [u.first_name, u.last_name].filter(Boolean).join(" ") || u.username;
                        const pct = Math.min(100, Math.round((u.used_today / u.daily_limit) * 100));

                        let barColor = "#10b981";
                        let badgeHtml = `<span style="display:inline-flex; align-items:center; gap:6px; padding:4px 10px; border-radius:20px; font-size:0.8rem; font-weight:600; background:#dcfce3; color:#15803d;"><span style="width:8px; height:8px; border-radius:50%; background:#10b981;"></span>Active</span>`;
                        let warnText = `<span style="color:var(--text-muted); font-size:0.85rem;">Not Triggered (&lt;80%)</span>`;

                        if (u.ai_status === "locked") {
                            barColor = "#ef4444";
                            const reason = !u.ai_enabled ? "Admin Locked" : "100% Limit Exhausted";
                            badgeHtml = `<span style="display:inline-flex; align-items:center; gap:6px; padding:4px 10px; border-radius:20px; font-size:0.8rem; font-weight:600; background:#fee2e2; color:#b91c1c;"><span style="width:8px; height:8px; border-radius:50%; background:#ef4444;"></span>Locked (${reason})</span>`;
                            if (pct >= 80) warnText = `<span style="color:#b45309; font-weight:600; font-size:0.85rem;">⚠️ Sent at 80%</span>`;
                        } else if (u.ai_status === "warning") {
                            barColor = "#f59e0b";
                            badgeHtml = `<span style="display:inline-flex; align-items:center; gap:6px; padding:4px 10px; border-radius:20px; font-size:0.8rem; font-weight:600; background:#fef3c7; color:#b45309;"><span style="width:8px; height:8px; border-radius:50%; background:#f59e0b;"></span>Warning (≥80%)</span>`;
                            warnText = `<span style="color:#b45309; font-weight:600; font-size:0.85rem;">⚠️ Warning Mail Triggered</span>`;
                        }

                        tr.innerHTML = `
                            <td>
                                <div style="font-weight:600;">${esc(fullName)}</div>
                                <div style="font-size:0.8rem; color:var(--text-muted);">@${esc(u.username)}</div>
                            </td>
                            <td style="min-width:180px;">
                                <div style="display:flex; justify-content:space-between; font-size:0.85rem; margin-bottom:4px;">
                                    <strong>${u.used_today} / ${u.daily_limit} queries</strong>
                                    <span>${pct}%</span>
                                </div>
                                <div class="capsule-bar-bg"><div class="capsule-bar-fill" style="width:${pct}%; background:${barColor};"></div></div>
                            </td>
                            <td>${warnText}</td>
                            <td>${badgeHtml}</td>
                            <td style="text-align:right;">
                                <button class="btn-secondary ${u.ai_enabled ? 'text-danger' : ''}" style="padding:0.4rem 0.85rem; font-size:0.82rem;" data-toggle="${esc(u.username)}">
                                    ${u.ai_enabled ? "Lock" : "Unlock"}
                                </button>
                            </td>
                        `;
                        aiTbody.appendChild(tr);
                    });

                    aiTbody.querySelectorAll("[data-toggle]").forEach(btn => {
                        btn.onclick = async () => {
                            const userObj = adminUsersCache.find(x => x.username === btn.dataset.toggle);
                            if (!userObj) return;
                            try {
                                const res = await apiCall(`/api/admin/toggle-ai/${userObj.username}`, {
                                    method: "POST",
                                    headers: { "Content-Type": "application/json" },
                                    body: JSON.stringify({ enable: !userObj.ai_enabled })
                                });
                                showToast(res.message, "success");
                                loadAdminUsers();
                            } catch (err) { showToast(err.message, "error"); }
                        };
                    });
                }
            }
        } catch (err) { console.error("Failed to load admin users", err); }
    }

    function openDetailsModal(username) {
        const u = adminUsersCache.find(x => x.username === username);
        if (!u) return;
        document.getElementById("k-username").value = u.username;
        document.getElementById("details-title").innerText = `Employee Details: @${u.username}`;

        ORG_KEYS.forEach(k => {
            const el = document.getElementById(`k-${k}`);
            if (el) el.value = u[k] || "";
        });

        document.getElementById("k-email").value = u.email || "";
        document.getElementById("k-phone").value = u.phone || "";
        document.getElementById("k-address").value = u.address || "";
        document.getElementById("k-city_state").value = u.city_state || "";
        document.getElementById("k-pin_country").value = [u.pin_code, u.country].filter(Boolean).join(", ");
        document.getElementById("k-skills").value = u.skills || "";
        document.getElementById("k-experience_years").value = u.experience_years || "";
        document.getElementById("k-education").value = u.education || "";
        const colEl = document.getElementById("k-college_university");
        if (colEl) colEl.value = u.college_university || "";

        document.getElementById("admin-details-modal").classList.remove("hidden");
    }

    function getDynamicPeriodLabel() {
        const now = new Date();
        const p = currentUsageFilter.period;
        if (p === "today") {
            const dd = String(now.getDate()).padStart(2, "0");
            const mm = String(now.getMonth() + 1).padStart(2, "0");
            return `Today's Activity (${dd}-${mm}-${now.getFullYear()})`;
        } else if (p === "week") {
            const weekOfMonth = String(Math.min(4, Math.ceil(now.getDate() / 7))).padStart(2, "0");
            const monthShort = now.toLocaleString("default", { month: "short", year: "numeric" });
            return `Weekly Activity Trend (Week ${weekOfMonth} • ${monthShort})`;
        } else if (p === "month") {
            return `${now.toLocaleString("default", { month: "long", year: "numeric" })} — Activity Trend`;
        } else if (p === "custom" && currentUsageFilter.start_date) {
            const s = formatToDDMMYYYY(currentUsageFilter.start_date);
            const e = currentUsageFilter.end_date ? formatToDDMMYYYY(currentUsageFilter.end_date) : "Today";
            return `Custom Activity Trend (${s} to ${e})`;
        }
        return "Lifetime Activity Trend";
    }

    async function loadAdminUsageAnalytics() {
        const tbody = document.getElementById("admin-analytics-tbody");
        if (!tbody) return;
        const qs = new URLSearchParams(currentUsageFilter).toString();
        try {
            const data = await apiCall(`/api/admin/usage-analytics?${qs}`);
            adminUsageCache = data.summary || [];
            renderAdminAnalyticsTable();
        } catch (err) {
            showToast("Error", "error");
        }
    }

    function renderAdminAnalyticsTable() {
        const tbody = document.getElementById("admin-analytics-tbody");
        if (!tbody) return;
        tbody.innerHTML = "";

        if (!adminUsageCache || !adminUsageCache.length) {
            tbody.innerHTML = `<tr><td colspan="4" style="text-align:center; padding:2rem; color:var(--text-muted);">No user data found for this filter.</td></tr>`;
            return;
        }

        const featureFilter = document.getElementById("admin-feature-filter");
        const selectedFeature = featureFilter ? featureFilter.value : "orion_story";

        adminUsageCache.forEach(row => {
            const tr = document.createElement("tr");
            tr.style.cursor = "pointer";
            tr.title = "Click to view interactive charts";
            const featureCount = row[selectedFeature] || 0;

            tr.innerHTML = `
                <td>
                    <div style="font-weight:600; color:var(--accent);">${esc(row.full_name)}</div>
                    <div style="font-size:0.8rem; color:var(--text-muted);">@${esc(row.username)} • ${esc(row.department)}</div>
                </td>
                <td><strong>${row.total_queries}</strong></td>
                <td><span style="font-size:1.05rem; font-weight:700; color: var(--text-main);">${featureCount}</span></td>
                <td>${row.failed}</td>
            `;
            tr.onclick = () => renderAdminEmployeeCharts(row);
            tbody.appendChild(tr);
        });
    }

    function renderAdminEmployeeCharts(empRow) {
        const periodLabel = getDynamicPeriodLabel();
        const titleEl = document.getElementById("analytics-chart-title");
        if (titleEl) titleEl.innerText = `${empRow.full_name} (@${empRow.username}) — ${periodLabel}`;

        const subtitleEl = document.getElementById("admin-trend-chart-subtitle");
        if (subtitleEl) subtitleEl.innerText = periodLabel;

        Charts.render("adminFeaturePieChart", {
            type: "doughnut",
            data: {
                labels: ["Orion Story", "Orion (AI)", "SentimentIQ"],
                datasets: [{
                    data: [empRow.orion_story || 0, empRow.orion_nl_query || 0, empRow.sentiment_iq || 0],
                    backgroundColor: ["#4f46e5", "#10b981", "#f59e0b"],
                    borderWidth: 0
                }]
            },
            options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: "bottom" } } }
        });

        const rawDays = Object.keys(empRow.daily_breakdown || {}).sort();
        const formattedDays = rawDays.map(d => formatToDDMMYYYY(d));
        const counts = rawDays.map(d => empRow.daily_breakdown[d]);

        const innerContainer = document.querySelector("#admin-charts-modal .chart-inner-container");
        if (innerContainer) innerContainer.style.minWidth = Math.max(700, formattedDays.length * 55) + "px";

        Charts.render("adminDailyBarChart", {
            type: "bar",
            data: {
                labels: formattedDays.length ? formattedDays : ["No Queries in Selected Period"],
                datasets: [{
                    label: `Queries (${periodLabel})`,
                    data: counts.length ? counts : [0],
                    backgroundColor: "#4f46e5",
                    borderRadius: 6,
                    maxBarThickness: 48
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                scales: {
                    x: { ticks: { autoSkip: false, maxRotation: 45, minRotation: 0 } },
                    y: { beginAtZero: true, ticks: { precision: 0 } }
                }
            }
        });

        document.getElementById("admin-charts-modal").classList.remove("hidden");
    }

    async function loadAdminStorageGovernance() {
        try {
            const gov = await apiCall("/api/admin/storage-governance?stale_days=30");
            document.getElementById("gov-total-mb").innerText = `${gov.total_mb} MB (${gov.total_gb} GB)`;
            document.getElementById("gov-total-files").innerText = gov.total_files;
            document.getElementById("gov-stale-mb").innerText = `${gov.stale_mb} MB`;
            document.getElementById("gov-stale-count").innerText = gov.stale_files_count;

            if (gov.employees && gov.employees.length) {
                const top = gov.employees[0];
                document.getElementById("gov-top-consumer").innerText = top.full_name;
                document.getElementById("gov-top-consumer-sub").innerText = `${top.size_mb} MB (${top.share_pct}% of server space)`;
            } else {
                document.getElementById("gov-top-consumer").innerText = "None";
                document.getElementById("gov-top-consumer-sub").innerText = "0 MB used";
            }

            const empTbody = document.getElementById("gov-emp-storage-tbody");
            empTbody.innerHTML = "";
            if (!gov.employees.length) {
                empTbody.innerHTML = `<tr><td colspan="6" style="text-align:center; padding:2rem; color:var(--text-muted);">No files stored on server.</td></tr>`;
            } else {
                gov.employees.forEach(e => {
                    const tr = document.createElement("tr");
                    tr.innerHTML = `
                        <td><strong>${esc(e.full_name)}</strong> <span style="color:var(--text-muted); font-size:0.8rem;">(@${esc(e.username)})</span></td>
                        <td>${e.file_count}</td>
                        <td><strong>${e.size_mb} MB</strong></td>
                        <td>${e.share_pct}%</td>
                        <td>${e.oldest_days} days ago</td>
                        <td style="text-align:right;">
                            <button class="btn-secondary text-danger" style="padding:0.35rem 0.7rem; font-size:0.8rem;" data-purge-emp="${esc(e.username)}">Purge All</button>
                        </td>
                    `;
                    empTbody.appendChild(tr);
                });
                empTbody.querySelectorAll("[data-purge-emp]").forEach(btn => {
                    btn.onclick = async () => {
                        const u = btn.dataset.purgeEmp;
                        if (!confirm(`Purge ALL datasets uploaded by '${u}'?`)) return;
                        const res = await apiCall("/api/admin/storage/purge", {
                            method: "POST", headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({ mode: "employee", username: u })
                        });
                        showToast(res.message, "success");
                        loadAdminStorageGovernance();
                    };
                });
            }

            const topEmps = gov.employees.slice(0, 5);
            const othersEmps = gov.employees.slice(5);
            const othersMb = Number(othersEmps.reduce((sum, e) => sum + (e.size_mb || 0), 0).toFixed(2));
            const hasOthers = othersEmps.length > 0;

            const chartLabels = topEmps.map(e => e.full_name);
            const chartData = topEmps.map(e => e.size_mb);
            const actualValues = [...chartData];

            if (hasOthers) {
                chartLabels.push(`Others (${othersEmps.length})`);
                // Agar 0 MB hai to bhi ek thin clickable sliver dikhega taaki user click karke sheet khol sake
                const minSliver = gov.total_mb > 0 ? Number((gov.total_mb * 0.015).toFixed(3)) : 0.1;
                chartData.push(othersMb > 0 ? othersMb : minSliver);
                actualValues.push(othersMb);
            }

            const openStorageOthersModal = () => {
                let modal = document.getElementById("gov-others-sheet-modal");
                if (!modal) {
                    modal = document.createElement("div");
                    modal.id = "gov-others-sheet-modal";
                    modal.className = "hidden system-modal-overlay";
                    modal.style.zIndex = "9200";
                    modal.innerHTML = `
                        <div style="background: var(--surface); border-radius: 12px; width: 90vw; max-width: 720px; max-height: 85vh; display: flex; flex-direction: column; padding: 1.5rem 2rem; box-shadow: 0 20px 40px rgba(0,0,0,0.22);">
                            <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid var(--border); padding-bottom: 0.85rem; margin-bottom: 1rem;">
                                <div>
                                    <h3 id="gov-others-title" style="margin: 0; font-size: 1.2rem; color: var(--text-main);">Remaining Users Storage</h3>
                                    <p id="gov-others-sub" style="margin: 0.2rem 0 0; font-size: 0.84rem; color: var(--text-muted);"></p>
                                </div>
                                <button id="btn-close-gov-others" class="btn-icon" style="font-size: 1.5rem;">&times;</button>
                            </div>
                            <div style="margin-bottom: 0.85rem;">
                                <input type="text" id="gov-others-search" placeholder="Search user name or ID..." style="width: 100%; padding: 0.6rem 0.9rem; border: 1px solid var(--border); border-radius: 8px; font-size: 0.9rem;">
                            </div>
                            <div class="table-responsive" style="flex: 1; max-height: 55vh; min-height: 220px;">
                                <table class="activity-table">
                                    <thead>
                                        <tr>
                                            <th style="width: 60px;">#</th>
                                            <th>User</th>
                                            <th style="text-align: right;">Files</th>
                                            <th style="text-align: right;">Space Used</th>
                                            <th style="text-align: right;">% Share</th>
                                        </tr>
                                    </thead>
                                    <tbody id="gov-others-tbody"></tbody>
                                </table>
                            </div>
                        </div>
                    `;
                    document.body.appendChild(modal);
                    document.getElementById("btn-close-gov-others").onclick = () => modal.classList.add("hidden");
                }

                const renderRows = (q = "") => {
                    const term = q.trim().toLowerCase();
                    const filtered = term
                        ? othersEmps.filter(e => e.full_name.toLowerCase().includes(term) || e.username.toLowerCase().includes(term))
                        : othersEmps;
                    const tbody = document.getElementById("gov-others-tbody");
                    if (!filtered.length) {
                        tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding:2rem; color:var(--text-muted);">No matching users found.</td></tr>`;
                        return;
                    }
                    tbody.innerHTML = filtered.map((e, idx) => `
                        <tr>
                            <td style="color: var(--text-muted); font-weight: 600;">#${idx + 6}</td>
                            <td>
                                <strong style="color: var(--text-main);">${esc(e.full_name)}</strong>
                                <span style="color: var(--text-muted); font-size: 0.8rem;">(@${esc(e.username)})</span>
                            </td>
                            <td style="text-align: right;">${e.file_count}</td>
                            <td style="text-align: right; font-weight: 700; color: var(--accent);">${e.size_mb} MB</td>
                            <td style="text-align: right; color: var(--text-muted);">${e.share_pct}%</td>
                        </tr>
                    `).join("");
                };

                document.getElementById("gov-others-title").textContent = `Other Users (${othersEmps.length})`;
                document.getElementById("gov-others-sub").textContent = `Combined storage beyond Top 5: ${othersMb} MB`;
                const searchInp = document.getElementById("gov-others-search");
                searchInp.value = "";
                searchInp.oninput = (ev) => renderRows(ev.target.value);
                renderRows("");
                modal.classList.remove("hidden");
            };

            Charts.render("govStorageChart", {
                type: "doughnut",
                data: {
                    labels: chartLabels.length ? chartLabels : ["No Data"],
                    datasets: [{
                        data: chartData.length ? chartData : [1],
                        backgroundColor: chartData.length
                            ? ["#4f46e5", "#10b981", "#f59e0b", "#06b6d4", "#ec4899", "#94a3b8"]
                            : ["#e2e8f0"],
                        borderWidth: 0,
                        cutout: "68%"
                    }]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    onHover: (evt, els) => {
                        const target = evt?.native?.target;
                        if (!target) return;
                        const isOthers = hasOthers && els.length && els[0].index === chartLabels.length - 1;
                        target.style.cursor = isOthers ? "pointer" : "default";
                    },
                    onClick: (evt, els) => {
                        if (hasOthers && els.length && els[0].index === chartLabels.length - 1) {
                            openStorageOthersModal();
                        }
                    },
                    plugins: {
                        legend: {
                            position: "bottom",
                            labels: { boxWidth: 12, padding: 14, font: { size: 12 } },
                            onClick: (e, legendItem, legend) => {
                                if (hasOthers && legendItem.index === chartLabels.length - 1) {
                                    openStorageOthersModal();
                                } else {
                                    Chart.overrides.doughnut.plugins.legend.onClick(e, legendItem, legend);
                                }
                            }
                        },
                        tooltip: {
                            enabled: chartData.length > 0,
                            callbacks: {
                                label: (ctx) => {
                                    const realMb = actualValues[ctx.dataIndex] ?? ctx.raw;
                                    const suffix = (hasOthers && ctx.dataIndex === chartLabels.length - 1) ? " (Click to view list)" : "";
                                    return ` ${ctx.label}: ${realMb} MB${suffix}`;
                                }
                            }
                        }
                    }
                }
            });

            const hintEl = document.getElementById("gov-table-count-hint");
            if (hintEl) {
                const isFilesActive = document.getElementById("btn-gov-tab-files")?.classList.contains("active");
                hintEl.textContent = isFilesActive
                    ? `${gov.files.length} Active File${gov.files.length === 1 ? "" : "s"}`
                    : `${gov.employees.length} Employee${gov.employees.length === 1 ? "" : "s"}`;
            }

            const filesTbody = document.getElementById("gov-files-tbody");
            filesTbody.innerHTML = "";
            if (!gov.files.length) {
                filesTbody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding:2rem; color:var(--text-muted);">Server storage is completely clean.</td></tr>`;
            } else {
                gov.files.forEach(f => {
                    const tr = document.createElement("tr");
                    const ageBadge = f.is_stale
                        ? `<span style="background:#fee2e2; color:#b91c1c; padding:3px 8px; border-radius:12px; font-size:0.78rem; font-weight:600;">${f.age_days} days old (Stale)</span>`
                        : `<span style="color:var(--text-muted); font-size:0.85rem;">${f.age_days} days ago</span>`;
                    tr.innerHTML = `
                        <td><strong>${esc(f.filename)}</strong></td>
                        <td>@${esc(f.owner_username)}</td>
                        <td>${f.size_mb} MB</td>
                        <td>${ageBadge}</td>
                        <td style="text-align:right;">
                            <button class="btn-secondary text-danger" style="padding:0.35rem 0.7rem; font-size:0.8rem;" data-purge-file="${esc(f.upload_id)}">Purge</button>
                        </td>
                    `;
                    filesTbody.appendChild(tr);
                });
                filesTbody.querySelectorAll("[data-purge-file]").forEach(btn => {
                    btn.onclick = async () => {
                        const res = await apiCall("/api/admin/storage/purge", {
                            method: "POST", headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({ mode: "single", upload_id: btn.dataset.purgeFile })
                        });
                        showToast(res.message, "success");
                        loadAdminStorageGovernance();
                    };
                });
            }
        } catch (err) { console.error("Failed to load storage governance", err); }
    }

    document.addEventListener("DOMContentLoaded", () => {
        const btnAdminUsers = document.getElementById("btn-admin-users");
        const btnAdminAnalytics = document.getElementById("btn-admin-analytics");
        const btnAdminStorage = document.getElementById("btn-admin-storage");
        const btnAdminAI = document.getElementById("btn-admin-ai");

        const secAdminUsers = document.getElementById("admin-sec-users");
        const secAdminAnalytics = document.getElementById("admin-sec-analytics");
        const secAdminStorage = document.getElementById("admin-sec-storage");
        const secAdminAI = document.getElementById("admin-sec-ai");

        function switchAdminTab(activeBtn, activeSec) {
            [btnAdminUsers, btnAdminAnalytics, btnAdminStorage, btnAdminAI].forEach(b => b?.classList.remove("active"));
            [secAdminUsers, secAdminAnalytics, secAdminStorage, secAdminAI].forEach(s => s?.classList.add("hidden-section"));
            activeBtn?.classList.add("active");
            activeSec?.classList.remove("hidden-section");
        }

        if (btnAdminUsers) btnAdminUsers.onclick = () => { switchAdminTab(btnAdminUsers, secAdminUsers); loadAdminUsers(); };
        if (btnAdminAnalytics) btnAdminAnalytics.onclick = () => { switchAdminTab(btnAdminAnalytics, secAdminAnalytics); loadAdminUsageAnalytics(); };
        if (btnAdminStorage) btnAdminStorage.onclick = () => { switchAdminTab(btnAdminStorage, secAdminStorage); loadAdminStorageGovernance(); };
        if (btnAdminAI) btnAdminAI.onclick = () => { switchAdminTab(btnAdminAI, secAdminAI); loadAdminUsers(); };

        const createUserForm = document.getElementById("admin-create-user-form");
        if (createUserForm) {
            createUserForm.addEventListener("submit", async (e) => {
                e.preventDefault();
                const btn = createUserForm.querySelector("button[type='submit']");
                setBtnLoading(btn, true, "Adding...");
                try {
                    const res = await apiCall("/api/admin/create-user", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                            first_name: document.getElementById("new-emp-fname").value.trim(),
                            last_name: document.getElementById("new-emp-lname").value.trim(),
                            email: document.getElementById("new-emp-email").value.trim()
                        })
                    });
                    showToast(res.message, "success");
                    createUserForm.reset();
                    loadAdminUsers();
                } catch (err) { showToast(err.message, "error"); }
                finally { setBtnLoading(btn, false); }
            });
        }

        document.getElementById("close-details-modal")?.addEventListener("click", () => {
            document.getElementById("admin-details-modal").classList.add("hidden");
        });

        const adminOrgForm = document.getElementById("admin-org-form");
        if (adminOrgForm) {
            adminOrgForm.addEventListener("submit", async (e) => {
                e.preventDefault();
                const submitBtn = adminOrgForm.querySelector("button[type='submit']");
                setBtnLoading(submitBtn, true, "Saving...");
                const uname = document.getElementById("k-username").value;
                const payload = {};
                ORG_KEYS.forEach(k => {
                    const el = document.getElementById(`k-${k}`);
                    if (el) payload[k] = el.value;
                });
                try {
                    const res = await apiCall(`/api/admin/user/${uname}/org-profile`, {
                        method: "PUT",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify(payload)
                    });
                    showToast(res.message, "success");
                    document.getElementById("admin-details-modal").classList.add("hidden");
                    loadAdminUsers();
                } catch (err) { showToast(err.message, "error"); }
                finally { setBtnLoading(submitBtn, false); }
            });
        }

        const periodGroup = document.getElementById("usage-period-group");
        const empFilterSelect = document.getElementById("filter-employee-select");
        const btnApplyUsageFilter = document.getElementById("btn-apply-usage-filter");

        if (periodGroup) {
            periodGroup.querySelectorAll("[data-period]").forEach(btn => {
                btn.onclick = () => {
                    periodGroup.querySelectorAll("[data-period]").forEach(b => b.classList.remove("active"));
                    btn.classList.add("active");
                    currentUsageFilter.period = btn.dataset.period;
                    if (currentUsageFilter.period === "custom") {
                        document.getElementById("custom-date-modal").classList.remove("hidden");
                    }
                };
            });
        }

        if (empFilterSelect) empFilterSelect.onchange = () => { currentUsageFilter.employee = empFilterSelect.value; };

        if (btnApplyUsageFilter) {
            btnApplyUsageFilter.onclick = async () => {
                if (currentUsageFilter.period === "custom" && !currentUsageFilter.start_date) {
                    document.getElementById("custom-date-modal").classList.remove("hidden");
                    return;
                }
                setBtnLoading(btnApplyUsageFilter, true, "Applying...");
                try {
                    await loadAdminUsageAnalytics();
                    showToast("Applied", "success");
                } finally { setBtnLoading(btnApplyUsageFilter, false); }
            };
        }

        document.getElementById("btn-apply-custom-date")?.addEventListener("click", async () => {
            const start = document.getElementById("filter-start-date").value;
            const end = document.getElementById("filter-end-date").value;
            if (!start) return showToast("Select Date.", "error");
            currentUsageFilter.start_date = start;
            currentUsageFilter.end_date = end;
            document.getElementById("custom-date-modal").classList.add("hidden");
            await loadAdminUsageAnalytics();
            showToast("Applied", "success");
        });

        document.getElementById("close-custom-date-modal")?.addEventListener("click", () => {
            document.getElementById("custom-date-modal").classList.add("hidden");
            if (!currentUsageFilter.start_date && periodGroup) {
                currentUsageFilter.period = "today";
                periodGroup.querySelectorAll("[data-period]").forEach(b => b.classList.remove("active"));
                periodGroup.querySelector("[data-period='today']")?.classList.add("active");
            }
        });

        document.getElementById("admin-feature-filter")?.addEventListener("change", renderAdminAnalyticsTable);

        const exportModal = document.getElementById("export-format-modal");
        const btnOpenExportModal = document.getElementById("btn-open-export-modal");

        async function triggerUsageExport(fmt, clickedBtn) {
            if (empFilterSelect) currentUsageFilter.employee = empFilterSelect.value;
            setBtnLoading(clickedBtn, true, `Preparing .${fmt}...`);
            setBtnLoading(btnOpenExportModal, true, "Exporting...");
            try {
                const qs = new URLSearchParams({ ...currentUsageFilter, fmt }).toString();
                await downloadApiBlob(`/api/admin/usage-export?${qs}`, `Usage_Export.${fmt}`);
                exportModal?.classList.add("hidden");
                showToast("Downloaded", "success");
            } catch (err) {
                showToast("Error", "error");
            } finally {
                setBtnLoading(clickedBtn, false);
                setBtnLoading(btnOpenExportModal, false);
            }
        }

        btnOpenExportModal?.addEventListener("click", () => exportModal?.classList.remove("hidden"));
        document.getElementById("close-export-modal")?.addEventListener("click", () => exportModal?.classList.add("hidden"));
        document.getElementById("btn-confirm-export-xlsx")?.addEventListener("click", function () { triggerUsageExport("xlsx", this); });
        document.getElementById("btn-confirm-export-csv")?.addEventListener("click", function () { triggerUsageExport("csv", this); });
        document.getElementById("close-charts-modal")?.addEventListener("click", () => document.getElementById("admin-charts-modal").classList.add("hidden"));

        const btnGovEmp = document.getElementById("btn-gov-tab-emp");
        const btnGovFiles = document.getElementById("btn-gov-tab-files");
        const paneGovEmp = document.getElementById("gov-pane-emp");
        const paneGovFiles = document.getElementById("gov-pane-files");

        btnGovEmp?.addEventListener("click", () => {
            btnGovEmp.classList.add("active");
            btnGovFiles?.classList.remove("active");
            paneGovEmp?.classList.remove("hidden");
            paneGovFiles?.classList.add("hidden");
            const hintEl = document.getElementById("gov-table-count-hint");
            if (hintEl) hintEl.textContent = `${paneGovEmp?.querySelectorAll("tbody tr").length || 0} Users`;
        });

        btnGovFiles?.addEventListener("click", () => {
            btnGovFiles.classList.add("active");
            btnGovEmp?.classList.remove("active");
            paneGovFiles?.classList.remove("hidden");
            paneGovEmp?.classList.add("hidden");
            const hintEl = document.getElementById("gov-table-count-hint");
            if (hintEl) hintEl.textContent = `${paneGovFiles?.querySelectorAll("tbody tr").length || 0} Active Files`;
        });
    });

    return { loadAdminUsers };
})();
/* ============================================================================
   Nexora — Data Processing (Visual ETL) Module
   Architecture: Standard Lobby/Room + Global Discard Modal Integration
   ============================================================================ */

window.DataProcessing = (() => {
  const PAGE_SIZE = 50;
  const { apiCall, showToast, setBtnLoading, esc } = window.AppCore;

  const state = {
    uploadId: null,
    datasetName: "Dataset",
    isCleaned: false,
    steps: [],          
    undoStack: [],
    redoStack: [],
    previewRows: [],
    originalRows: 0,
    totalRows: 0,
    totalNulls: null,
    totalDupes: null,
    columnsMeta: [],    
    skippedMap: {},     
    currentPage: 1,
    activeOp: null,
    hasUnsaved: false,
    isSaved: false
  };

  const $ = (id) => document.getElementById(id);

  function notify(msg, typeOrError = false) {
    const type = typeof typeOrError === "string" ? typeOrError : (typeOrError ? "error" : "success");
    showToast(msg, type);
  }

  function typeSymbol(dtype = "") {
    const d = String(dtype).toLowerCase();
    if (d.includes("int") || d.includes("float") || d.includes("numeric")) return "123";
    if (d.includes("bool")) return "T/F";
    if (d.includes("date") || d.includes("time")) return "📅";
    return "ABC";
  }

  function isNumericCol(colName) {
    const meta = state.columnsMeta.find((c) => c.name === colName);
    return meta ? typeSymbol(meta.dtype) === "123" : false;
  }

  function getColumnOptions(filterFn = null) {
    const cols = filterFn ? state.columnsMeta.filter(filterFn) : state.columnsMeta;
    return cols
      .map((c) => `<option value="${esc(c.name)}">${esc(c.name)} (${typeSymbol(c.dtype)})</option>`)
      .join("");
  }

  function computeColMetric(colName, strategy) {
    const vals = state.previewRows.map((r) => r[colName]).filter((v) => v !== null && v !== undefined && v !== "");
    if (!vals.length) return "N/A";

    if (strategy === "mode") {
      const freq = {};
      let best = vals[0], maxC = 0;
      for (const v of vals) {
        const k = String(v);
        freq[k] = (freq[k] || 0) + 1;
        if (freq[k] > maxC) { maxC = freq[k]; best = v; }
      }
      return best;
    }

    const nums = vals.map(Number).filter((n) => !Number.isNaN(n)).sort((a, b) => a - b);
    if (!nums.length) return "N/A";
    if (strategy === "mean") {
      return Number((nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(4));
    }
    if (strategy === "median") {
      const mid = Math.floor(nums.length / 2);
      return nums.length % 2 !== 0 ? nums[mid] : Number(((nums[mid - 1] + nums[mid]) / 2).toFixed(4));
    }
    return "—";
  }

  // Smart filter to only show columns that ACTUALLY have missing values
  function getNullableColumnOptions() {
    const hasNulls = state.columnsMeta.filter(c => c.nulls > 0);
    if (!hasNulls.length) return `<option value="" disabled>No missing values detected</option>`;
    return hasNulls.map((c) => `<option value="${esc(c.name)}">${esc(c.name)} (${typeSymbol(c.dtype)})</option>`).join("");
  }

  const OP_DEFS = {
    drop_na: {
      title: "Drop Missing Values",
      render: () => `<select id="dp-f-col"><option value="">All Columns (Any Null)</option>${getNullableColumnOptions()}</select>`,
      build: () => {
        const col = $("dp-f-col").value;
        return { op: "drop_na", params: col ? { columns: [col] } : {}, summary: col ? `Drop NA in "${col}"` : "Drop NA (All Columns)" };
      }
    },
    fill_missing: {
      title: "Fill Missing Values",
      render: () => `
        <select id="dp-f-col">${getNullableColumnOptions()}</select>
        <select id="dp-f-strategy">
          <option value="custom">Custom Value</option>
          <option value="mean">Mean</option>
          <option value="median">Median</option>
          <option value="mode">Mode</option>
          <option value="ffill">Forward Fill (ffill)</option>
          <option value="bfill">Backward Fill (bfill)</option>
        </select>
        <input type="text" id="dp-f-val" placeholder="Enter value..." />
        <span id="dp-f-calc-badge" class="dp-calc-badge hidden"></span>`,
      onMount: () => {
        const colEl = $("dp-f-col"), stratEl = $("dp-f-strategy"), valEl = $("dp-f-val"), badgeEl = $("dp-f-calc-badge");
        if (!colEl.value) {
            stratEl.disabled = true; valEl.disabled = true;
            return;
        }

        const syncFillUI = () => {
          const numCol = isNumericCol(colEl.value);
          [...stratEl.options].forEach((opt) => {
            if (opt.value === "mean" || opt.value === "median") opt.disabled = !numCol;
          });
          if (!numCol && (stratEl.value === "mean" || stratEl.value === "median")) stratEl.value = "mode";

          const strat = stratEl.value;
          if (strat === "custom") {
            valEl.classList.remove("hidden");
            badgeEl.classList.add("hidden");
            valEl.value = "";
            valEl.placeholder = numCol ? "Numeric (e.g. 0)" : "Text (e.g. Unknown)";
          } else if (strat === "ffill" || strat === "bfill") {
            valEl.classList.add("hidden");
            badgeEl.classList.remove("hidden");
            badgeEl.textContent = strat === "ffill" ? "FFILL: Propagate previous row value" : "BFILL: Propagate next row value";
          } else {
            valEl.classList.add("hidden");
            badgeEl.classList.remove("hidden");
            badgeEl.textContent = `${strat.toUpperCase()}: ${computeColMetric(colEl.value, strat)}`;
          }
        };
        colEl.addEventListener("change", syncFillUI);
        stratEl.addEventListener("change", syncFillUI);
        syncFillUI();
      },
      build: () => {
        const col = $("dp-f-col").value, strat = $("dp-f-strategy").value;
        if (!col) throw new Error("No column available with missing values.");
        if (strat === "custom") {
          const raw = $("dp-f-val").value;
          if (raw === "") throw new Error("Enter a custom fill value.");
          const val = isNumericCol(col) ? Number(raw) : raw;
          if (isNumericCol(col) && Number.isNaN(val)) throw new Error(`Column "${col}" is numeric.`);
          return { op: "fill_value", params: { column: col, value: val }, summary: `Fill "${col}" with ${val}` };
        }
        return { op: "advanced_impute", params: { column: col, strategy: strat }, summary: `Impute "${col}" (${strat})` };
      }
    },
    drop_duplicates: {
      title: "Drop Duplicate Rows",
      render: () => `<select id="dp-f-col"><option value="">All Columns (Exact Match)</option>${getColumnOptions()}</select>`,
      build: () => {
        const col = $("dp-f-col").value;
        return { op: "drop_duplicates", params: col ? { columns: [col] } : {}, summary: col ? `Drop Duplicates on "${col}"` : "Drop Exact Duplicate Rows" };
      }
    },
    filter_rows: {
      title: "Filter Rows",
      render: () => `
        <select id="dp-f-col">${getColumnOptions()}</select>
        <select id="dp-f-cond"><option value="equals">Equals (=)</option><option value="greater_than">Greater Than (&gt;)</option><option value="less_than">Less Than (&lt;)</option><option value="contains">Contains Text</option></select>
        <input type="text" id="dp-f-val" placeholder="Value..." />`,
      build: () => {
        const col = $("dp-f-col").value, condition = $("dp-f-cond").value, raw = $("dp-f-val").value;
        if (!col || raw === "") throw new Error("Select column and filter value.");
        const value = (condition === "greater_than" || condition === "less_than" || isNumericCol(col)) && !Number.isNaN(Number(raw)) ? Number(raw) : raw;
        return { op: "filter_rows", params: { column: col, condition, value }, summary: `Filter "${col}" ${condition.replace("_", " ")} ${value}` };
      }
    },
    cap_outliers: {
      title: "Cap Outliers (IQR)",
      render: () => `<select id="dp-f-col">${getColumnOptions((c) => typeSymbol(c.dtype) === "123")}</select>`,
      build: () => {
        const col = $("dp-f-col").value;
        if (!col) throw new Error("Select a numeric column.");
        return { op: "cap_outliers", params: { column: col }, summary: `Cap Outliers: "${col}"` };
      }
    },
    drop_outliers: {
      title: "Drop Outliers (IQR)",
      render: () => `<select id="dp-f-col">${getColumnOptions((c) => typeSymbol(c.dtype) === "123")}</select>`,
      build: () => {
        const col = $("dp-f-col").value;
        if (!col) throw new Error("Select a numeric column.");
        return { op: "drop_outliers", params: { column: col }, summary: `Drop Outliers: "${col}"` };
      }
    },
    normalize_text: {
      title: "Normalize Text",
      render: () => `
        <select id="dp-f-col">${getColumnOptions((c) => typeSymbol(c.dtype) === "ABC")}</select>
        <select id="dp-f-act"><option value="lowercase">lowercase</option><option value="uppercase">UPPERCASE</option><option value="title">Title Case</option><option value="strip">Trim Spaces</option></select>`,
      build: () => {
        const col = $("dp-f-col").value, action = $("dp-f-act").value;
        if (!col) throw new Error("Select a text column.");
        return { op: "normalize_text", params: { column: col, action }, summary: `Text ${action}: "${col}"` };
      }
    },
    replace_value: {
      title: "Replace Value",
      render: () => `
        <select id="dp-f-col">${getColumnOptions()}</select>
        <input type="text" id="dp-f-old" placeholder="Find value..." />
        <input type="text" id="dp-f-new" placeholder="Replace with..." />`,
      build: () => {
        const col = $("dp-f-col").value, oldRaw = $("dp-f-old").value, newRaw = $("dp-f-new").value;
        if (!col || oldRaw === "") throw new Error("Provide target value.");
        const cast = (v) => (isNumericCol(col) && v !== "" && !Number.isNaN(Number(v)) ? Number(v) : v);
        return { op: "replace_value", params: { column: col, target_value: cast(oldRaw), new_value: cast(newRaw) }, summary: `Replace "${oldRaw}" → "${newRaw}" in "${col}"` };
      }
    },

    change_dtype: {
      title: "Change Data Type",
      render: () => `
        <select id="dp-f-col">${getColumnOptions()}</select>
        <select id="dp-f-type"><option value="int64">Integer (123)</option><option value="float64">Decimal (123)</option><option value="str">Text (ABC)</option><option value="datetime64">Datetime (📅)</option><option value="bool">Boolean (T/F)</option></select>`,
      build: () => {
        const col = $("dp-f-col").value, type = $("dp-f-type").value;
        return { op: "change_dtype", params: { column: col, type }, summary: `Convert "${col}" → ${type}` };
      }
    },

    rename_column: {
      title: "Rename Column",
      render: () => `
        <select id="dp-f-col">${getColumnOptions()}</select>
        <input type="text" id="dp-f-new" placeholder="New column name..." />`,
      build: () => {
        const old_name = $("dp-f-col").value, new_name = $("dp-f-new").value.trim();
        if (!old_name || !new_name) throw new Error("Enter new column name.");
        return { op: "rename_column", params: { old_name, new_name }, summary: `Rename "${old_name}" → "${new_name}"` };
      }
    },

    split_column: {
      title: "Split Column",
      render: () => `
        <select id="dp-f-col">${getColumnOptions((c) => typeSymbol(c.dtype) === "ABC")}</select>
        <input type="text" id="dp-f-delim" value="," placeholder="Delimiter (,)" style="width:90px" />`,
      build: () => {
        const col = $("dp-f-col").value, delimiter = $("dp-f-delim").value || ",";
        if (!col) throw new Error("Select a text column.");
        return { op: "split_column", params: { column: col, delimiter }, summary: `Split "${col}" by "${delimiter}"` };
      }
    },

    empty_to_null: {
      title: "Empty/Whitespace to NULL",
      render: () => `<select id="dp-f-col"><option value="ALL">All Text Columns</option>${getColumnOptions((c) => typeSymbol(c.dtype) === "ABC")}</select>`,
      build: () => {
        const col = $("dp-f-col").value;
        return { op: "empty_to_null", params: { column: col }, summary: col === "ALL" ? "Convert all empty strings to NULL" : `Convert empty strings to NULL in "${col}"` };
      }
    },

    drop_null_threshold: {
      title: "Drop Columns by Null %",
      render: () => `<input type="number" id="dp-f-thresh" value="80" min="1" max="100" style="width:70px;" /> <span style="font-size:12px; color:var(--text-muted);">% or more nulls</span>`,
      build: () => {
        const thresh = Number($("dp-f-thresh").value);
        if (thresh < 1 || thresh > 100) throw new Error("Threshold must be between 1 and 100.");
        return { op: "drop_null_threshold", params: { threshold: thresh }, summary: `Drop columns with ≥${thresh}% Nulls` };
      }
    },

    clean_text_nlp: {
      title: "Clean Text (NLP)",
      render: () => `
        <select id="dp-f-col">${getColumnOptions((c) => typeSymbol(c.dtype) === "ABC")}</select>
        <div style="display:flex; gap:10px; align-items:center; background:#0f172a; border:1px solid #475569; padding:0 10px; height:30px; border-radius:5px;">
          <label style="font-size:11.5px; display:flex; align-items:center; gap:4px; cursor:pointer;"><input type="checkbox" id="chk-url" style="height:auto;" checked> URLs</label>
          <label style="font-size:11.5px; display:flex; align-items:center; gap:4px; cursor:pointer;"><input type="checkbox" id="chk-html" style="height:auto;" checked> HTML</label>
          <label style="font-size:11.5px; display:flex; align-items:center; gap:4px; cursor:pointer;"><input type="checkbox" id="chk-spec" style="height:auto;"> Symbols</label>
          <label style="font-size:11.5px; display:flex; align-items:center; gap:4px; cursor:pointer;"><input type="checkbox" id="chk-space" style="height:auto;" checked> Spaces</label>
        </div>`,
      build: () => {
        const col = $("dp-f-col").value;
        if (!col) throw new Error("Select a text column.");
        return { 
          op: "clean_text_nlp", 
          params: { column: col, remove_urls: $("chk-url").checked, remove_html: $("chk-html").checked, remove_special: $("chk-spec").checked, collapse_spaces: $("chk-space").checked }, 
          summary: `Clean Text (NLP) on "${col}"` 
        };
      }
    },

    drop_columns: {
      title: "Drop Columns",
      render: () => `<select id="dp-f-cols" multiple data-placeholder="Select columns to drop...">${getColumnOptions()}</select>`,
      build: () => {
        const sel = $("dp-f-cols");
        const cols = Array.from(sel.selectedOptions).map(o => o.value);
        if (!cols.length) throw new Error("Select at least one column.");
        return { op: "drop_columns", params: { columns: cols }, summary: `Drop ${cols.length} Column(s)` };
      }
    },

    math_column: {
      title: "Math Column",
      render: () => `
        <select id="dp-f-c1">${getColumnOptions((c) => typeSymbol(c.dtype) === "123")}</select>
        <select id="dp-f-op"><option value="add">+</option><option value="sub">−</option><option value="mul">×</option><option value="div">÷</option></select>
        <select id="dp-f-c2">${getColumnOptions((c) => typeSymbol(c.dtype) === "123")}</select>
        <input type="text" id="dp-f-name" placeholder="New col name..." />`,
      build: () => {
        const col1 = $("dp-f-c1").value, col2 = $("dp-f-c2").value, operator = $("dp-f-op").value, new_col_name = $("dp-f-name").value.trim();
        if (!col1 || !col2 || !new_col_name) throw new Error("Fill all math fields.");
        return { op: "math_column", params: { col1, col2, operator, new_col_name }, summary: `${new_col_name} = ${col1} ${operator} ${col2}` };
      }
    },
    extract_datetime: {
      title: "Extract Date Part",
      render: () => `
        <select id="dp-f-col">${getColumnOptions()}</select>
        <select id="dp-f-part"><option value="year">Year</option><option value="month">Month</option><option value="day">Day</option><option value="weekday">Weekday</option></select>`,
      build: () => {
        const col = $("dp-f-col").value, part = $("dp-f-part").value;
        return { op: "extract_datetime", params: { column: col, part }, summary: `Extract ${part} from "${col}"` };
      }
    },
    binning: {
      title: "Numeric Binning",
      render: () => `
        <select id="dp-f-col">${getColumnOptions((c) => typeSymbol(c.dtype) === "123")}</select>
        <input type="text" id="dp-f-bins" placeholder="Edges: 0,50,100" />
        <input type="text" id="dp-f-labels" placeholder="Labels: Low,High" />
        <input type="text" id="dp-f-name" placeholder="New col name" />`,
      build: () => {
        const col = $("dp-f-col").value;
        const bins = $("dp-f-bins").value.split(",").map((x) => Number(x.trim())).filter((n) => !Number.isNaN(n));
        const labels = $("dp-f-labels").value.split(",").map((x) => x.trim()).filter(Boolean);
        const new_col_name = $("dp-f-name").value.trim() || `${col}_binned`;
        if (bins.length < 2 || labels.length !== bins.length - 1) throw new Error("Edges count must be Labels count + 1.");
        return { op: "binning", params: { column: col, bins, labels, new_col_name }, summary: `Bin "${col}" → "${new_col_name}"` };
      }
    },
    label_encode: {
      title: "Label Encode",
      render: () => `<select id="dp-f-col">${getColumnOptions((c) => typeSymbol(c.dtype) === "ABC")}</select>`,
      build: () => {
        const col = $("dp-f-col").value;
        return { op: "label_encode", params: { column: col }, summary: `Label Encode: "${col}"` };
      }
    },
    one_hot_encode: {
      title: "One-Hot Encode",
      render: () => `<select id="dp-f-col">${getColumnOptions((c) => typeSymbol(c.dtype) === "ABC")}</select>`,
      build: () => {
        const col = $("dp-f-col").value;
        return { op: "one_hot_encode", params: { column: col }, summary: `One-Hot Encode: "${col}"` };
      }
    },
    standard_scale: {
      title: "Standard Scale (Z-Score)",
      render: () => `<select id="dp-f-col">${getColumnOptions((c) => typeSymbol(c.dtype) === "123")}</select>`,
      build: () => {
        const col = $("dp-f-col").value;
        return { op: "standard_scale", params: { columns: [col] }, summary: `Standard Scale: "${col}"` };
      }
    },
    min_max_scale: {
      title: "Min-Max Scale (0–1)",
      render: () => `<select id="dp-f-col">${getColumnOptions((c) => typeSymbol(c.dtype) === "123")}</select>`,
      build: () => {
        const col = $("dp-f-col").value;
        return { op: "min_max_scale", params: { columns: [col] }, summary: `Min-Max Scale: "${col}"` };
      }
    }
  };

  // ---------- Unified Sleek Compact Dropdowns ----------
  function enhanceConfigDropdowns(container) {
    container.querySelectorAll("select").forEach((sel) => {
      sel.style.display = "none";
      const isMulti = sel.multiple;
      const wrap = document.createElement("div");
      wrap.className = "dp-cselect";

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "dp-cselect-btn";
      const lbl = document.createElement("span");
      const caret = document.createElement("span");
      caret.textContent = "▾";
      btn.append(lbl, caret);

      const menu = document.createElement("div");
      menu.className = "dp-cselect-menu";

      const syncView = () => {
        btn.disabled = sel.disabled;
        const opts = Array.from(sel.options);
        if (isMulti) {
          const picked = opts.filter((o) => o.selected);
          lbl.textContent = picked.length
            ? (picked.length === 1 ? picked[0].textContent : `${picked.length} columns selected`)
            : (sel.dataset.placeholder || "Select columns...");
        } else {
          const cur = opts[sel.selectedIndex];
          lbl.textContent = cur ? cur.textContent : "Select...";
        }

        menu.innerHTML = "";
        opts.forEach((opt, idx) => {
          const item = document.createElement("div");
          item.className = `dp-cselect-opt${opt.selected ? " active" : ""}${opt.disabled ? " disabled" : ""}`;
          if (isMulti) {
            const cb = document.createElement("input");
            cb.type = "checkbox";
            cb.checked = opt.selected;
            item.appendChild(cb);
          }
          const txt = document.createElement("span");
          txt.textContent = opt.textContent;
          item.appendChild(txt);

          item.addEventListener("click", (e) => {
            e.stopPropagation();
            if (opt.disabled) return;
            if (isMulti) {
              opt.selected = !opt.selected;
              sel.dispatchEvent(new Event("change"));
              syncView();
            } else {
              sel.selectedIndex = idx;
              sel.dispatchEvent(new Event("change"));
              menu.classList.remove("open");
              syncView();
            }
          });
          menu.appendChild(item);
        });
      };

      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (sel.disabled) return;
        const wasOpen = menu.classList.contains("open");
        document.querySelectorAll(".dp-cselect-menu").forEach((m) => m.classList.remove("open"));
        if (!wasOpen) {
          syncView();
          menu.classList.add("open");
        }
      });

      sel.parentNode.insertBefore(wrap, sel.nextSibling);
      wrap.append(btn, menu);
      setTimeout(syncView, 0);
    });
  }

  // ---------- History (Undo / Redo) ----------
  function setApplyButtonState(enabled) {
    const btnApply = $("btn-dp-apply-room");
    if (btnApply) {
      btnApply.disabled = !enabled;
      btnApply.style.opacity = enabled ? "1" : "0.5";
    }
  }

  function markDirty() {
    state.hasUnsaved = true;
    state.isSaved = false;
    $("dp-room-badge").textContent = "Unsaved Draft";
    $("dp-room-badge").style.background = "#fef3c7";
    $("dp-room-badge").style.color = "#b45309";
    
    setApplyButtonState(state.steps.some((s) => s.enabled !== false));

    const btnSaveRoom = $("btn-dp-save-room");
    if (btnSaveRoom) {
      btnSaveRoom.disabled = false;
      btnSaveRoom.style.opacity = "1";
    }
    const btnSaveLobby = $("btn-dp-save-lobby");
    if (btnSaveLobby) {
      btnSaveLobby.disabled = false;
      btnSaveLobby.style.opacity = "1";
    }
    syncLobbyState();
  }

  function commitSteps(nextSteps) {
    state.undoStack.push(JSON.stringify(state.steps));
    state.redoStack = [];
    state.steps = nextSteps;
    markDirty();
    syncHistoryButtons();
    refreshPreview();
  }

  function undo() {
    if (!state.undoStack.length) return;
    state.redoStack.push(JSON.stringify(state.steps));
    state.steps = JSON.parse(state.undoStack.pop());
    markDirty();
    syncHistoryButtons();
    refreshPreview();
  }

  function redo() {
    if (!state.redoStack.length) return;
    state.undoStack.push(JSON.stringify(state.steps));
    state.steps = JSON.parse(state.redoStack.pop());
    markDirty();
    syncHistoryButtons();
    refreshPreview();
  }

  function syncHistoryButtons() {
    $("dp-btn-undo").disabled = state.undoStack.length === 0;
    $("dp-btn-redo").disabled = state.redoStack.length === 0;
    $("dp-step-badge").textContent = state.steps.length;
  }

  // ---------- Backend Sync & Preview ----------
  let previewSeq = 0, previewCtl = null;

  async function refreshPreview() {
    if (!state.uploadId) return;
    $("dp-loading-pill").classList.remove("hidden");
    
    // BUG 7 FIX: AbortController and sequence counter to prevent race conditions on fast clicks
    previewCtl?.abort(); 
    previewCtl = new AbortController();
    const currentSeq = ++previewSeq;

    // Send full step info including IDs for accurate mapping
    const activeSteps = state.steps
      .filter((s) => s.enabled !== false)
      .map(({ id, op, params }) => ({ id, op, params }));

    try {
      const res = await apiCall("/api/data-processing/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ upload_id: state.uploadId, steps: activeSteps }),
        signal: previewCtl.signal
      });

      if (currentSeq !== previewSeq) return; // Ignore stale request

      state.previewRows = res.preview_data || [];
      state.originalRows = res.original_rows ?? state.previewRows.length;
      state.totalRows = res.total_rows ?? state.previewRows.length;
      state.totalNulls = res.total_nulls ?? null;
      state.totalDupes = res.total_dupes ?? null;
      if (Array.isArray(res.columns_meta) && res.columns_meta.length) {
        state.columnsMeta = res.columns_meta;
      } else if (state.previewRows.length) {
        const keys = Object.keys(state.previewRows[0]);
        state.columnsMeta = keys.map((k) => {
          const sample = state.previewRows.find((r) => r[k] !== null && r[k] !== undefined)?.[k];
          const inferred = typeof sample === "number" ? "float64" : typeof sample === "boolean" ? "bool" : "object";
          // If backend didn't send null counts, calculate them manually from preview rows
          const nullsCount = state.previewRows.filter(r => r[k] === null || r[k] === undefined || r[k] === "").length;
          return { name: k, dtype: inferred, nulls: nullsCount };
        });
      }

      state.skippedMap = {};
      (res.skipped_details || []).forEach((item) => {
        const idx = activeSteps.findIndex(
          (st) => st.op === item.step?.op && JSON.stringify(st.params) === JSON.stringify(item.step?.params)
        );
        if (idx !== -1) state.skippedMap[idx] = item.reason;
      });

      state.currentPage = 1;
      updateTelemetry();
      renderTable();
      renderDrawerSteps();
    } catch (err) {
      if (err.name !== "AbortError") notify(err.message, true);
    } finally {
      $("dp-loading-pill").classList.add("hidden");
    }
  }

  function updateTelemetry() {
    const rows = state.previewRows;
    const cols = state.columnsMeta.length || (rows[0] ? Object.keys(rows[0]).length : 0);

    const orig = Number(state.originalRows || rows.length);
    const curr = Number(state.totalRows ?? rows.length);
    const diff = curr - orig;
    const totalRowsEl = $("dp-stat-total-rows");
    if (totalRowsEl) {
      if (diff !== 0) {
        const sign = diff > 0 ? "+" : "";
        const color = diff < 0 ? "#f87171" : "#4ade80";
        totalRowsEl.innerHTML = `${orig.toLocaleString()} → ${curr.toLocaleString()} <span style="color:${color};font-weight:700;">(${sign}${diff.toLocaleString()})</span>`;
      } else {
        totalRowsEl.textContent = curr.toLocaleString();
      }
    }

    $("dp-stat-rows").textContent = rows.length.toLocaleString();
    $("dp-stat-cols").textContent = cols.toLocaleString();
    $("dp-stat-nulls").textContent = (state.totalNulls !== null ? state.totalNulls : 0).toLocaleString();
    $("dp-stat-dupes").textContent = (state.totalDupes !== null ? state.totalDupes : 0).toLocaleString();
  }

  function renderTable() {
    const thead = $("dp-table-head"), tbody = $("dp-table-body");
    const total = state.previewRows.length;

    if (!total) {
      thead.innerHTML = "";
      tbody.innerHTML = `<tr><td style="padding:24px;color:#94a3b8;">No rows to display in preview.</td></tr>`;
      $("dp-page-info").textContent = "Showing 0–0 of 0 preview rows";
      $("dp-page-num").textContent = "Page 1 / 1";
      $("dp-btn-prev").disabled = true;
      $("dp-btn-next").disabled = true;
      return;
    }

    const cols = state.columnsMeta.length ? state.columnsMeta : Object.keys(state.previewRows[0]).map((name) => ({ name, dtype: "object" }));

    thead.innerHTML = `<tr>
      <th class="dp-row-idx">#</th>
      ${cols.map((c) => `<th><div class="dp-th-inner"><span class="dp-type-sym">${typeSymbol(c.dtype)}</span><span>${esc(c.name)}</span></div></th>`).join("")}
    </tr>`;

    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    state.currentPage = Math.min(Math.max(1, state.currentPage), totalPages);
    const startIdx = (state.currentPage - 1) * PAGE_SIZE;
    const slice = state.previewRows.slice(startIdx, startIdx + PAGE_SIZE);

    tbody.innerHTML = slice.map((row, i) => {
        const rowNum = startIdx + i + 1;
        const cells = cols.map((c) => {
            const val = row[c.name];
            if (val === null || val === undefined || val === "") return `<td><span class="dp-null-pill">NULL</span></td>`;
            return `<td title="${esc(val)}">${esc(val)}</td>`;
          }).join("");
        return `<tr><td class="dp-row-idx">${rowNum}</td>${cells}</tr>`;
      }).join("");

    $("dp-page-info").textContent = `Showing ${startIdx + 1}–${startIdx + slice.length} of ${total} preview rows`;
    $("dp-page-num").textContent = `Page ${state.currentPage} / ${totalPages}`;
    $("dp-btn-prev").disabled = state.currentPage <= 1;
    $("dp-btn-next").disabled = state.currentPage >= totalPages;
  }

  // ---------- Config Strip & Ribbon ----------
  function openConfigStrip(opKey) {
    const def = OP_DEFS[opKey];
    if (!def) return;
    state.activeOp = opKey;
    $("dp-config-title").textContent = def.title;
    const fieldsEl = $("dp-config-fields");
    fieldsEl.innerHTML = def.render();
    $("dp-config-strip").classList.remove("hidden");
    enhanceConfigDropdowns(fieldsEl);
    if (typeof def.onMount === "function") def.onMount();
  }

  function closeConfigStrip() {
    state.activeOp = null;
    $("dp-config-strip").classList.add("hidden");
    $("dp-config-fields").innerHTML = "";
  }

  function handleAddStep() {
    if (!state.activeOp) return;
    try {
      const built = OP_DEFS[state.activeOp].build();
      const next = [
        ...state.steps,
        { id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, op: built.op, params: built.params, summary: built.summary, enabled: true },
      ];
      commitSteps(next);
      closeConfigStrip(); // Fix: Close strip immediately after adding step to prevent duplicates
    } catch (err) { notify(err.message, true); }
  }

  // ---------- Slide-Over Pipeline Drawer ----------
  function toggleDrawer(open) {
    $("dp-drawer").classList.toggle("hidden", !open);
    $("dp-drawer-backdrop").classList.toggle("hidden", !open);
  }

  function renderDrawerSteps() {
    const list = $("dp-steps-list");
    if (!state.steps.length) {
      list.innerHTML = `<div style="color:#94a3b8;font-size:12.5px;padding:16px;text-align:center;">No transformation steps added yet.<br>Pick an operation from the top ribbon.</div>`;
      return;
    }

    let activeCounter = -1;
    list.innerHTML = state.steps
      .map((step, idx) => {
        const isEnabled = step.enabled !== false;
        if (isEnabled) activeCounter++;
        const errReason = isEnabled ? state.skippedMap[activeCounter] : null;
        const dotClass = !isEnabled ? "paused" : errReason ? "err" : "ok";

        return `
          <div class="dp-step-card ${!isEnabled ? "paused" : ""} ${errReason ? "has-error" : ""}">
            <div class="dp-step-top">
              <div class="dp-step-label">
                <span class="dp-status-dot ${dotClass}" title="${errReason ? esc(errReason) : isEnabled ? "Applied" : "Paused"}"></span>
                <span>${idx + 1}. ${esc(step.summary || step.op)}</span>
              </div>
              <div class="dp-step-btns">
                <button type="button" data-act="toggle" data-idx="${idx}" title="${isEnabled ? "Pause step" : "Resume step"}">${isEnabled ? "⏸" : "▶"}</button>
                <button type="button" data-act="up" data-idx="${idx}" ${idx === 0 ? "disabled" : ""} title="Move Up">↑</button>
                <button type="button" data-act="down" data-idx="${idx}" ${idx === state.steps.length - 1 ? "disabled" : ""} title="Move Down">↓</button>
                <button type="button" data-act="del" data-idx="${idx}" title="Remove">×</button>
              </div>
            </div>
            ${errReason ? `<div class="dp-step-err-msg">${esc(errReason)}</div>` : ""}
          </div>`;
      }).join("");
  }

  // ---------- Save, Apply & Discard ----------
  async function saveSession(returnToLobby = true) {
    if (!state.uploadId) return false;
    const btnLobby = $("btn-dp-save-lobby");
    const btnRoom = $("btn-dp-save-room");
    setBtnLoading(btnLobby, true, "Saving...");
    setBtnLoading(btnRoom, true, "Saving...");

    const payloadSteps = state.steps; 
    try {
      await apiCall("/api/data-processing/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ upload_id: state.uploadId, steps: payloadSteps }),
      });
      state.hasUnsaved = false;
      state.isSaved = true;
      notify("Session Saved", "success");

      if (returnToLobby) {
        closeSession();
      } else {
        syncLobbyState();
      }
      return true;
    } catch (err) {
      notify(err.message, true);
      return false;
    } finally {
      setBtnLoading(btnLobby, false);
      setBtnLoading(btnRoom, false);
    }
  }

  async function applyPipelineToDataset() {
    if (!state.uploadId) return;
    const activeSteps = state.steps
      .filter((s) => s.enabled !== false)
      .map(({ op, params }) => ({ op, params }));

    if (!activeSteps.length) {
      notify("Add at least one active step first.", true);
      return;
    }

    const btn = $("btn-dp-apply-room");
    setBtnLoading(btn, true, "Applying...");
    try {
      const res = await apiCall("/api/data-processing/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ upload_id: state.uploadId, steps: activeSteps }),
      });
      
      if (res.skipped_count > 0) {
        notify(`Applied ${res.applied_count} steps. Skipped ${res.skipped_count} (Check pipeline drawer)`, "info");
        toggleDrawer(true);
      } else {
        notify("Changes applied. Review preview and click Save Session when ready.", "success");
      }
      
      // Grey out Apply until a new step/edit is made; keep session unsaved until user clicks Save Session
      setApplyButtonState(false);
      $("dp-room-cleaned").classList.remove("hidden");
      if (window.AppCore?.RamCache) delete window.AppCore.RamCache[state.uploadId];
      
      window.dispatchEvent(new CustomEvent("dataset:cleaned", { detail: { uploadId: state.uploadId } }));
    } catch (err) {
      notify(err.message, true);
    } finally {
      setBtnLoading(btn, false);
    }
  }

  async function discardSession() {
    if (!state.uploadId) return;
    try {
      await apiCall(`/api/uploads/${state.uploadId}/discard?feature=processing`, { method: "POST" });
      closeSession();
      notify("Unsaved changes discarded", "success");
    } catch (err) {
      notify(err.message, true);
    }
  }

  function closeSession() {
    state.uploadId = null;
    state.steps = [];
    state.hasUnsaved = false;
    state.isSaved = false;
    syncLobbyState();
    window.switchAppView("dpLobby");
  }

  function attemptClose() {
    if (state.hasUnsaved) {
      $("discard-modal-msg").textContent = "You have unsaved ETL steps. Discarding will revert to your last saved pipeline state.";
      $("discard-session-modal").classList.remove("hidden");
      
      $("btn-modal-save").onclick = async () => {
        const saved = await saveSession();
        if (saved) {
            $("discard-session-modal").classList.add("hidden");
            closeSession();
        }
      };
      
      $("btn-modal-discard").onclick = () => {
        $("discard-session-modal").classList.add("hidden");
        discardSession();
      };
      
      $("btn-modal-cancel-discard").onclick = () => {
        $("discard-session-modal").classList.add("hidden");
      };
    } else {
      closeSession();
    }
  }

  // ---------- Public APIs for App.js Integration ----------
  async function openDataset(uploadId, meta) {
    state.uploadId = uploadId;
    state.datasetName = meta.filename || "dataset.csv";
    state.isCleaned = Boolean(meta.is_cleaned);
    state.hasUnsaved = false;
    state.undoStack = [];
    state.redoStack = [];
    
    // BUG 8 FIX: Clear old state completely before opening new file to prevent data flash
    state.previewRows = [];
    state.columnsMeta = [];
    state.skippedMap = {};
    $("dp-table-head").innerHTML = "";
    $("dp-table-body").innerHTML = "";
    
    closeConfigStrip();
    
    $("dp-room-filename").textContent = state.datasetName;
    $("dp-room-cleaned").classList.toggle("hidden", !state.isCleaned);

    window.switchAppView("dpRoom");

    // Load any previously saved pipeline steps for this dataset
    try {
      const res = await apiCall(`/api/data-processing/${uploadId}/pipeline`);
      state.steps = Array.isArray(res.steps)
        ? res.steps.map((s, i) => ({ id: s.id || `saved_${i}`, op: s.op, params: s.params || {}, summary: s.summary || `${s.op}`, enabled: s.enabled !== false }))
        : [];
    } catch {
      state.steps = [];
    }

    const hasSavedPipeline = state.steps.length > 0;
    state.isSaved = hasSavedPipeline;
    $("dp-room-badge").textContent = hasSavedPipeline ? "Saved" : "Unsaved Draft";
    $("dp-room-badge").style.background = hasSavedPipeline ? "#dcfce3" : "#fef3c7";
    $("dp-room-badge").style.color = hasSavedPipeline ? "#15803d" : "#b45309";

    const btnSaveRoom = $("btn-dp-save-room");
    if (btnSaveRoom) {
      btnSaveRoom.disabled = true;
      btnSaveRoom.style.opacity = "0.5";
    }
    setApplyButtonState(false);

    syncLobbyState();
    syncHistoryButtons();
    await refreshPreview();
  }

  function syncLobbyState() {
    const card = $("dp-active-session-card");
    const navZone = $("dp-nav-files-zone");
    const isUnsaved = Boolean(state.uploadId && !state.isSaved);

    if (navZone) {
      navZone.style.opacity = isUnsaved ? "0.5" : "1";
      navZone.style.filter = isUnsaved ? "grayscale(1)" : "none";
      navZone.style.cursor = isUnsaved ? "not-allowed" : "pointer";
    }

    if (!card) return;
    if (isUnsaved) {
      card.classList.remove("hidden");
      $("dp-session-filename").textContent = state.datasetName;
      const st = $("dp-session-status");
      st.textContent = "Unsaved Draft";
      st.style.background = "#fef3c7";
      st.style.color = "#b45309";
    } else {
      card.classList.add("hidden");
    }
  }

  function hasUnsavedSession() { return Boolean(state.uploadId && !state.isSaved); }
  function getActiveUploadId() { return state.uploadId; }

  // ---------- Event Wiring ----------
  function bindEvents() {
    // Ribbon dropdown toggles
    document.querySelectorAll(".dp-menu-trigger").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const menuId = `dp-menu-${btn.dataset.menu}`;
        const target = $(menuId);
        const wasOpen = target.classList.contains("open");
        document.querySelectorAll(".dp-dropdown").forEach((d) => d.classList.remove("open"));
        if (!wasOpen) target.classList.add("open");
      });
    });

    document.querySelectorAll(".dp-dropdown button[data-op]").forEach((item) => {
      item.addEventListener("click", () => {
        document.querySelectorAll(".dp-dropdown").forEach((d) => d.classList.remove("open"));
        openConfigStrip(item.dataset.op);
      });
    });

    document.addEventListener("click", () => {
      document.querySelectorAll(".dp-dropdown").forEach((d) => d.classList.remove("open"));
      document.querySelectorAll(".dp-cselect-menu").forEach((m) => m.classList.remove("open"));
    });

    $("dp-btn-add-step")?.addEventListener("click", handleAddStep);
    $("dp-btn-close-config")?.addEventListener("click", closeConfigStrip);
    $("dp-btn-undo")?.addEventListener("click", undo);
    $("dp-btn-redo")?.addEventListener("click", redo);

    $("dp-btn-prev")?.addEventListener("click", () => { if (state.currentPage > 1) { state.currentPage--; renderTable(); } });
    $("dp-btn-next")?.addEventListener("click", () => { state.currentPage++; renderTable(); });

    $("dp-btn-drawer")?.addEventListener("click", () => toggleDrawer(true));
    $("dp-btn-close-drawer")?.addEventListener("click", () => toggleDrawer(false));
    $("dp-drawer-backdrop")?.addEventListener("click", () => toggleDrawer(false));

    $("dp-steps-list")?.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-act]");
      if (!btn) return;
      const idx = Number(btn.dataset.idx);
      const act = btn.dataset.act;
      const copy = state.steps.map((s) => ({ ...s }));

      if (act === "toggle") copy[idx].enabled = copy[idx].enabled === false;
      else if (act === "del") copy.splice(idx, 1);
      else if (act === "up" && idx > 0) [copy[idx - 1], copy[idx]] = [copy[idx], copy[idx - 1]];
      else if (act === "down" && idx < copy.length - 1) [copy[idx], copy[idx + 1]] = [copy[idx + 1], copy[idx]];
      commitSteps(copy);
    });

    // Lobby Card Navigation & Lock (Exact same as Workspace & Orion)
    $("dp-nav-files-zone")?.addEventListener("click", (e) => {
      if (state.uploadId && !state.isSaved) {
        e.stopImmediatePropagation();
        e.preventDefault();
        notify("Active session in progress close to continue.", true);
        return;
      }
      window.switchAppView?.("fileManager");
    });

    // Lobby Buttons
    $("btn-dp-resume")?.addEventListener("click", () => window.switchAppView("dpRoom"));
    $("btn-dp-save-lobby")?.addEventListener("click", saveSession);
    $("btn-dp-discard-lobby")?.addEventListener("click", attemptClose);
    
    // Room White Header Buttons
    $("btn-dp-save-room")?.addEventListener("click", saveSession);
    $("btn-dp-close-room")?.addEventListener("click", attemptClose);
    $("btn-dp-apply-room")?.addEventListener("click", applyPipelineToDataset);
  }

  let eventsBound = false;
  document.addEventListener("DOMContentLoaded", () => {
    if (!eventsBound) { bindEvents(); eventsBound = true; }
  });

  return { openDataset, syncLobbyState, hasUnsavedSession, getActiveUploadId, closeSession, saveSession, discardSession };
})();
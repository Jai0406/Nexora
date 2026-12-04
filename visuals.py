import pandas as pd
import numpy as np
import io
import matplotlib
matplotlib.use('Agg') # SERVER RULE: 'Agg' mode ensures backend headless drawing without GUI crashing
import matplotlib.pyplot as plt
from reportlab.lib.pagesizes import A4
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Image
from reportlab.lib.styles import getSampleStyleSheet
from profiler import _try_parse_dates 

PIE_CARDINALITY_LIMIT = 8
TOP_N_CATEGORIES = 15
HIST_BINS = 12
def _classify_columns_from_profile(columns_profile: dict) -> dict:
    """Reads previously assigned tags directly."""
    classification = {"numeric": [], "categorical": [], "datetime": [], "free_text": [], "boolean": []}
    
    for col, info in columns_profile.items():
        col_type = info.get("column_type")
        if col_type in classification:
            classification[col_type].append(col) 
    return classification

def _missing_bar_chart(df: pd.DataFrame) -> dict:
    """Missing values per column (Bar Chart)."""
    missing_data = df.isnull().sum()
    missing_data = missing_data[missing_data > 0].sort_values(ascending=False)

    return {
        "type": "bar",
        "labels": missing_data.index.tolist(),
        "values": [int(v) for v in missing_data.values],
    }

def _dtype_pie_chart(classification: dict) -> dict:
    """Dataset me kitne numeric / categorical / datetime / text columns hain (Pie chart)."""
    labels, values = [], []
    categories = [
        ("Numeric", classification["numeric"]),
        ("Categorical", classification["categorical"]),
        ("Datetime", classification["datetime"]),
        ("Boolean", classification["boolean"]),
        ("Free Text", classification["free_text"])
    ]
    
    for label, cols in categories:
        if cols:
            labels.append(label)
            values.append(len(cols))
    return {"type": "pie", "labels": labels, "values": values}

def _numeric_histograms(df: pd.DataFrame, numeric_cols: list) -> dict:
    """Har numeric column ka histogram (discrete values ke liye exact counts, continuous ke liye bins)."""
    histograms = {}

    for col in numeric_cols:
        clean = df[col].dropna()
        if clean.empty or clean.nunique() <= 1:
            continue
        
        # SMART FIX: Agar column me <= 12 unique values hain (e.g. Ratings 1 to 5 ya 1 to 10),
        # toh 1.0-1.3 jaise khali bins mat banao — seedha exact sorted values dikhao!
        if clean.nunique() <= HIST_BINS:
            vc = clean.value_counts().sort_index()
            labels = [str(int(x)) if float(x).is_integer() else f"{float(x):.2f}" for x in vc.index]
            values = [int(c) for c in vc.values]
        else:
            counts, bin_edges = np.histogram(clean, bins=HIST_BINS)
            labels = [f"{bin_edges[i]:.1f} - {bin_edges[i + 1]:.1f}" for i in range(len(bin_edges) - 1)]
            values = [int(c) for c in counts]

        histograms[col] = {
            "type": "bar",
            "labels": labels,
            "values": values,
        }
    return histograms

def _boxplot_charts(df: pd.DataFrame, numeric_cols: list, columns_profile: dict) -> dict:
    """Five-number summary + outlier points, per numeric column, for a boxplot chart."""
    charts = {}
    for col in numeric_cols:
        clean = df[col].dropna()
        if clean.empty:
            continue
        info = columns_profile[col]
        bounds = info.get("outlier_bounds", {})
        lower, upper = bounds.get("lower"), bounds.get("upper")
        outliers = clean[(clean < lower) | (clean > upper)] if lower is not None else clean.iloc[0:0]
        charts[col] = {
            "min": float(clean.min()),
            "q1": info["describe"]["25%"],
            "median": info["describe"]["50%"],
            "q3": info["describe"]["75%"],
            "max": float(clean.max()),
            "outliers": [float(v) for v in outliers.head(50)],  # cap payload size
        }
    return charts

def _categorical_charts(df: pd.DataFrame, categorical_cols: list) -> dict:
    """Har categorical column ke top values ka pie ya bar chart."""
    charts = {}

    for col in categorical_cols:
        clean = df[col].dropna()
        if clean.empty:
            continue

        value_counts = clean.value_counts()
        chart_type = "pie" if value_counts.shape[0] <= PIE_CARDINALITY_LIMIT else "bar"

        top = value_counts.head(TOP_N_CATEGORIES)
        labels = [str(x) for x in top.index.tolist()]
        values = [int(v) for v in top.values]

        remainder = int(value_counts.iloc[TOP_N_CATEGORIES:].sum())
        if remainder > 0:
            labels.append("Other")
            values.append(remainder)

        charts[col] = {"type": chart_type, "labels": labels, "values": values}
    return charts

def _boolean_charts(columns_profile: dict, boolean_cols: list) -> dict:
    """Boolean columns ke liye simple True/False pie chart."""
    charts = {}
    for col in boolean_cols:
        info = columns_profile[col]
        charts[col] = {
            "type": "pie",
            "labels": ["True", "False"],
            "values": [info.get("true_count", 0), info.get("false_count", 0)],}
    return charts

def _build_text_bar_payload(kws: list, top_n: int = 15) -> dict:
    top = kws[:top_n]
    rem = kws[top_n:]
    labels = [kw["word"] for kw in top]
    values = [kw["count"] for kw in top]
    if rem:
        labels.append("Other")
        values.append(int(sum(kw["count"] for kw in rem)))
    return {
        "labels": labels,
        "values": values,
        "other_items": [{"rank": i + top_n + 1, "value": kw["word"], "count": kw["count"]} for i, kw in enumerate(rem)]
    }

def _free_text_charts(columns_profile: dict, free_text_cols: list) -> dict:
    """Profiler se extracted sentiment-wise NLP keywords (Top 15 + Other) ko Chart.js format me set karta hai."""
    charts = {}
    for col in free_text_cols:
        top_keywords = columns_profile[col].get("top_keywords", [])
        sent_kw = columns_profile[col].get("sentiment_keywords", {})
        if not top_keywords and not sent_kw:
            continue
        base_payload = _build_text_bar_payload(top_keywords, 15)
        charts[col] = {
            "type": "bar",
            "labels": base_payload["labels"],
            "values": base_payload["values"],
            "other_items": base_payload["other_items"],
            "by_sentiment": {
                mode: _build_text_bar_payload(kws, 15)
                for mode, kws in sent_kw.items()
            }
        }
    return charts

def _correlation_heatmap(df: pd.DataFrame, numeric_cols: list, boolean_cols: list = None) -> dict:
    """Numeric (and optionally Boolean) columns ke beech correlation matrix.
       Overview toggle aur Workspace dono jagah use hoga."""
    
    cols_to_correlate = list(numeric_cols)
    
    # Agar boolean columns pass kiye gaye hain (toggle ON ya Workspace se selected), unhe add karo
    if boolean_cols:
        cols_to_correlate.extend(boolean_cols)
        
    if len(cols_to_correlate) < 2:
        return {}

    # Copy banate hain taaki original df modify na ho
    temp_df = df[cols_to_correlate].copy()
    
    # Boolean (True/False) ko 1.0/0.0 me convert karna taaki pandas corr() point-biserial calculate kar sake
    if boolean_cols:
         for col in boolean_cols:
             if col in temp_df.columns:
                 temp_df[col] = temp_df[col].astype(float)

    # Calculate Pearson correlation
    corr = temp_df.corr(numeric_only=True).round(3)
    corr = corr.fillna(0)

    return {
        "columns": corr.columns.tolist(),
        "matrix": corr.values.tolist(),
    }
    

def _date_timelines(df: pd.DataFrame, datetime_cols: list) -> dict:
    """Month-wise record count using consistent parsing logic."""
    timelines = {}

    for col in datetime_cols:
        # FIX: Reusing _try_parse_dates so formats and thresholds match profiler.py exactly
        parsed = _try_parse_dates(df[col])
        if parsed is None:
            continue
            
        clean = parsed.dropna()
        if clean.empty:
            continue

        monthly = clean.dt.to_period("M").value_counts().sort_index()
        timelines[col] = {
            "type": "line",
            "labels": [str(p) for p in monthly.index],
            "values": [int(v) for v in monthly.values],
        }

    return timelines

def get_chart_data(df: pd.DataFrame, columns_profile: dict) -> dict:
    classification = _classify_columns_from_profile(columns_profile)

    # Heatmap ke liye Top 15 numeric columns sort karke nikalo (Priority Score ke base par)
    num_cols = classification["numeric"]
    sorted_num_cols = sorted(num_cols, key=lambda c: columns_profile[c].get("priority_score", 0), reverse=True)[:15]

    charts_data = {
        "missing_bar_chart": _missing_bar_chart(df),
        "dtype_pie_chart": _dtype_pie_chart(classification),
        "numeric_histograms": _numeric_histograms(df, classification["numeric"]),
        "categorical_charts": _categorical_charts(df, classification["categorical"]),
        "boolean_charts": _boolean_charts(columns_profile, classification["boolean"]),
        "free_text_charts": _free_text_charts(columns_profile, classification["free_text"]),
        "correlation_heatmap": _correlation_heatmap(df, sorted_num_cols),
        "correlation_heatmap_with_bool": _correlation_heatmap(df, sorted_num_cols, classification["boolean"]),
        "date_timelines": _date_timelines(df, classification["datetime"]),
        "boxplot_charts": _boxplot_charts(df, classification["numeric"], columns_profile),
    }
    return charts_data

def validate_chart_selection(chart_type: str, grouped_df: pd.DataFrame, x_cols: list, y_col: str) -> tuple[bool, str]:
    """Safeguard logic to prevent chart rendering crashes based on data types."""
    if chart_type == "pie":
        # Pie charts get cluttered with too many categories
        if len(grouped_df) > 15:
            return False, "Pie chart gets too cluttered with more than 15 unique combinations. Please select fewer variables or switch to Bar chart."
    elif chart_type == "line":
        # Line charts typically need sequential data (like datetime) on the X-axis for meaningful trends
        # Simple heuristic: Check if the first X-column looks like a date/time or is heavily ordered
        pass # Line chart check is less strict, but we can add datetime checks here if needed in the future
    return True, "Valid"
    
def generate_workspace_chart(grouped_df: pd.DataFrame, x_cols: list, y_col: str, chart_type: str) -> dict:
    is_valid, msg = validate_chart_selection(chart_type, grouped_df, x_cols, y_col)
    if not is_valid:
        return {"error": msg}

    # Hierarchy Builder for Sunburst / Treemap
    if chart_type in ["sunburst", "treemap"]:
        def build_tree(df_subset, cols):
            if not cols:
                return []
            col = cols[0]
            res = []
            for val, grp in df_subset.groupby(col, dropna=True):
                node = {"name": str(val)}
                if len(cols) > 1:
                    node["children"] = build_tree(grp, cols[1:])
                else:
                    node["value"] = float(grp[y_col].sum()) # Leaf node value
                res.append(node)
            return res
            
        tree_data = build_tree(grouped_df, x_cols)
        return {
            "type": chart_type,
            "tree_data": tree_data,
            "x_columns": x_cols,
            "y_column": y_col
        }

    labels = grouped_df[x_cols].astype(str).agg(' - '.join, axis=1).tolist()
    values = grouped_df[y_col].astype(float).tolist()
    
    return {
        "type": chart_type,
        "labels": labels,
        "values": values,
        "x_columns": x_cols,
        "y_column": y_col
    }
    
def generate_comprehensive_pdf_bytes(df: pd.DataFrame, stats: dict, columns_profile: dict) -> bytes:
    """Memory me PDF generate karke byte-stream return karta hai."""
    buffer = io.BytesIO()
    doc = SimpleDocTemplate(buffer, pagesize=A4, rightMargin=30, leftMargin=30, topMargin=30, bottomMargin=30)
    styles = getSampleStyleSheet()
    story = []

    # 1. Title & Basic Stats
    story.append(Paragraph(f"Comprehensive Data Profile Report", styles['Title']))
    story.append(Spacer(1, 12))
    
    summary = f"Total Rows: {stats['total_rows']} | Total Columns: {stats['total_columns']} | Missing Cells: {stats['missing_pct']}%"
    story.append(Paragraph(summary, styles['Normal']))
    story.append(Spacer(1, 20))

    # 2. Loop Through High Priority Columns and Draw Mini Charts
    sorted_cols = sorted(columns_profile.keys(), key=lambda c: columns_profile[c].get("priority_score", 0), reverse=True)
    
    for col in sorted_cols[:25]: # Cap at Top 25 for safe PDF size/speed, you can adjust this
        info = columns_profile[col]
        story.append(Paragraph(f"Feature: <b>{col}</b> ({info['column_type']})", styles['Heading2']))
        
        # Details text
        details = f"Missing: {info['null_pct']}% | Unique: {info['nunique']} "
        if info.get("finding_badge"):
            details += f"| Alert: <font color='red'>{info['finding_badge']}</font>"
        story.append(Paragraph(details, styles['Normal']))
        story.append(Spacer(1, 10))

        # Render Mini Chart via Matplotlib
        fig, ax = plt.subplots(figsize=(5, 2))
        clean_data = df[col].dropna()

        try:
            if info['column_type'] == 'numeric' and not clean_data.empty:
                ax.hist(clean_data, bins=15, color='#4f46e5', alpha=0.7)
            elif info['column_type'] in ['categorical', 'boolean'] and not clean_data.empty:
                val_counts = clean_data.value_counts().head(5)
                ax.bar(val_counts.index.astype(str), val_counts.values, color='#10b981')
            else:
                ax.text(0.5, 0.5, 'No chart available', ha='center', va='center')
        except Exception:
            ax.text(0.5, 0.5, 'Chart rendering failed', ha='center', va='center')
            
        ax.set_xticks([]) # Hide heavy x-labels for clean look
        fig.tight_layout()

        # Convert plot to image bytes
        img_buffer = io.BytesIO()
        plt.savefig(img_buffer, format='png', dpi=100)
        img_buffer.seek(0)
        plt.close(fig)

        # Add image to PDF
        story.append(Image(img_buffer, width=300, height=120))
        story.append(Spacer(1, 15))

    doc.build(story)
    pdf_bytes = buffer.getvalue()
    buffer.close()
    return pdf_bytes
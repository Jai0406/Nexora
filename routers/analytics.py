import re
import numpy as np
import pandas as pd
from fastapi import APIRouter, Request, HTTPException, Depends, Body
from starlette.concurrency import run_in_threadpool
from utils import _save_bounded_cache_list, _check_ownership,get_valid_dataset
from profiler import _try_parse_dates, detect_column_type
from visuals import generate_workspace_chart
import database
import auth
import config

router = APIRouter()


def _top_n_or_other(s: pd.Series, n: int) -> pd.Series:
    top = s.value_counts().head(n).index
    return s.where(s.isin(top), "Other")


@router.post("/api/uploads/{upload_id}/heatmap")
def get_custom_heatmap(upload_id: str, payload: config.CustomHeatmapRequest, parquet_path: str = Depends(get_valid_dataset)):
    try:
        df = pd.read_parquet(parquet_path)
        numeric_cols = [c for c in payload.columns if c in df.columns and pd.api.types.is_numeric_dtype(df[c])]
        bool_cols = [c for c in payload.columns if c in df.columns and pd.api.types.is_bool_dtype(df[c])] if payload.include_bool else None

        if len(numeric_cols) + (len(bool_cols) if bool_cols else 0) < 2:
            raise HTTPException(status_code=400, detail="Select at least 2 valid numeric/boolean columns.")

        from visuals import _correlation_heatmap
        corr_data = _correlation_heatmap(df, numeric_cols, bool_cols)
        return {"status": "success", "heatmap": corr_data}
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Failed to generate custom heatmap: {str(e)}")


@router.post("/api/groupby")
def playground_groupby(payload: config.AnalyticsWorkspaceRequest, current_user: str = Depends(auth.get_current_user)):
    parquet_path = _check_ownership(payload.upload_id, current_user)

    if payload.agg_func not in config.ALLOWED_AGG_FUNCS:
        raise HTTPException(status_code=400, detail=f"agg_func must be one of {sorted(config.ALLOWED_AGG_FUNCS)}")
    if payload.sort_order not in {"asc", "desc"}:
        raise HTTPException(status_code=400, detail="sort_order must be 'asc' or 'desc'")

    try:
        cols_to_load = payload.x_cols.copy()
        if payload.y_col:
            cols_to_load.append(payload.y_col)
        cols_to_load = list(dict.fromkeys(cols_to_load))

        df = pd.read_parquet(parquet_path, columns=cols_to_load)

        if payload.chart_type == "heatmap":
            from visuals import _correlation_heatmap
            num_cols = [c for c in payload.x_cols if pd.api.types.is_numeric_dtype(df[c])]
            bool_cols = [c for c in payload.x_cols if pd.api.types.is_bool_dtype(df[c])]
            if len(num_cols) + len(bool_cols) < 2:
                raise HTTPException(status_code=400, detail="Heatmap requires at least 2 numeric/boolean columns.")
            return {
                "status": "success",
                "chart_data": {"type": "heatmap", **_correlation_heatmap(df, num_cols, bool_cols)},
                "metadata": {}
            }

        if payload.agg_func != "count":
            if not payload.y_col:
                raise HTTPException(status_code=400, detail="Select a numeric column to aggregate.")
            if not pd.api.types.is_numeric_dtype(df[payload.y_col]):
                raise HTTPException(status_code=400, detail=f"'{payload.y_col}' must be numeric to perform '{payload.agg_func}'.")

        if payload.date_granularity not in {"D", "W", "M", "Q", "Y"}:
            raise HTTPException(status_code=400, detail="Invalid date granularity.")
        for col in payload.date_cols:
            if col in df.columns:
                parsed = _try_parse_dates(df[col])
                if parsed is not None:
                    df[col] = parsed.dt.to_period(payload.date_granularity).astype(str)

        if payload.agg_func == "count":
            grouped_df = df.groupby(payload.x_cols, dropna=True).size().reset_index(name="Count")
            target_y = "Count"
        else:
            grouped = getattr(df.groupby(payload.x_cols, dropna=True)[payload.y_col], payload.agg_func)()
            grouped_df = grouped.reset_index()
            target_y = payload.y_col

        ascending = payload.sort_order == "asc"
        grouped_df = grouped_df.sort_values(by=target_y, ascending=ascending)

        total_groups = len(grouped_df)
        top_data = grouped_df.head(config.MAX_CHART_BUCKETS).copy()
        remainder_count = total_groups - len(top_data)

        if remainder_count > 0 and payload.agg_func in {"sum", "count"}:
            remainder_sum = grouped_df.iloc[config.MAX_CHART_BUCKETS:][target_y].sum()
            others_row = {col: "Others (Combined)" for col in payload.x_cols}
            others_row[target_y] = remainder_sum
            top_data = pd.concat([top_data, pd.DataFrame([others_row])], ignore_index=True)

        chart_result = generate_workspace_chart(top_data, payload.x_cols, target_y, payload.chart_type)

        if "error" in chart_result:
            raise HTTPException(status_code=400, detail=chart_result["error"])

        return {
            "status": "success",
            "chart_data": chart_result,
            "metadata": {"total_groups": total_groups, "shown_groups": len(top_data)}
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Could not compute groupby: {str(e)}")


@router.post("/api/scatter")
def playground_scatter(payload: config.ScatterRequest, current_user: str = Depends(auth.get_current_user)):
    if payload.x_col == payload.y_col:
        raise HTTPException(status_code=400, detail="X and Y columns cannot be the same for a scatter plot.")

    parquet_path = _check_ownership(payload.upload_id, current_user)

    cols_to_load = [payload.x_col, payload.y_col]
    if payload.color_col:
        cols_to_load.append(payload.color_col)
    if payload.size_col:
        cols_to_load.append(payload.size_col)
    cols_to_load = list(dict.fromkeys(cols_to_load))

    try:
        df = pd.read_parquet(parquet_path, columns=cols_to_load).dropna()
    except Exception:
        raise HTTPException(status_code=400, detail="Could not read selected columns.")

    df[payload.x_col] = pd.to_numeric(df[payload.x_col], errors="coerce")
    df[payload.y_col] = pd.to_numeric(df[payload.y_col], errors="coerce")

    if payload.size_col:
        df[payload.size_col] = pd.to_numeric(df[payload.size_col], errors="coerce")
    df = df.replace([np.inf, -np.inf], np.nan).dropna()

    if df.empty:
        raise HTTPException(status_code=400, detail="X and Y axes must contain valid numeric data.")
    if len(df) > config.MAX_SCATTER_POINTS:
        df = df.sample(config.MAX_SCATTER_POINTS, random_state=42)

    xs = df[payload.x_col].tolist()
    ys = df[payload.y_col].tolist()
    colors = _top_n_or_other(df[payload.color_col].astype(str), 10).tolist() if payload.color_col else None
    sizes = df[payload.size_col].tolist() if payload.size_col else None

    points = []
    for i in range(len(xs)):
        pt = {"x": xs[i], "y": ys[i]}
        if colors:
            pt["color"] = colors[i]
        if sizes:
            pt["size"] = sizes[i]
        points.append(pt)
    return {"points": points}


@router.post("/api/workspace/boxplot")
def workspace_boxplot(payload: config.WorkspaceBoxplotRequest, current_user: str = Depends(auth.get_current_user)):
    """Category-wise Boxplot math (Min, Q1, Median, Q3, Max, Outliers) on the fly."""
    parquet_path = _check_ownership(payload.upload_id, current_user)
    try:
        df = pd.read_parquet(parquet_path, columns=[payload.x_col, payload.y_col]).dropna()
        df[payload.y_col] = pd.to_numeric(df[payload.y_col], errors="coerce")
        df = df.dropna()

        total_cats = int(df[payload.x_col].nunique())
        df[payload.x_col] = _top_n_or_other(df[payload.x_col].astype(str), 30)

        results = {}
        for cat, group in df.groupby(payload.x_col):
            clean = group[payload.y_col]
            if len(clean) < 3:
                continue
            q1 = clean.quantile(0.25)
            q3 = clean.quantile(0.75)
            iqr = q3 - q1
            lower, upper = q1 - 1.5 * iqr, q3 + 1.5 * iqr
            outliers = clean[(clean < lower) | (clean > upper)].head(20).tolist()

            results[str(cat)] = {
                "min": float(clean.min()),
                "q1": float(q1),
                "median": float(clean.median()),
                "q3": float(q3),
                "max": float(clean.max()),
                "outliers": [float(x) for x in outliers],
            }

        return {
            "status": "success",
            "boxplot_data": results,
            "metadata": {"total_categories": total_cats, "shown_categories": len(results)}
        }
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Failed to generate boxplot data: {str(e)}")


@router.post("/api/workspace/crosstab")
def workspace_crosstab(payload: config.WorkspaceCrosstabRequest, current_user: str = Depends(auth.get_current_user)):
    """Cat vs Cat matrix (Heatmap/Stacked Bar)."""
    parquet_path = _check_ownership(payload.upload_id, current_user)
    try:
        df = pd.read_parquet(parquet_path, columns=[payload.x_col, payload.y_col]).dropna()
        tx, ty = int(df[payload.x_col].nunique()), int(df[payload.y_col].nunique())

        df[payload.x_col] = _top_n_or_other(df[payload.x_col].astype(str), 20)
        df[payload.y_col] = _top_n_or_other(df[payload.y_col].astype(str), 20)

        matrix = pd.crosstab(df[payload.x_col], df[payload.y_col])

        return {
            "status": "success",
            "x_labels": matrix.index.astype(str).tolist(),
            "y_labels": matrix.columns.astype(str).tolist(),
            "matrix": matrix.values.tolist(),
            "metadata": {
                "total_x": tx,
                "total_y": ty,
                "shown_x": int(matrix.shape[0]),
                "shown_y": int(matrix.shape[1])
            }
        }
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Failed to compute crosstab: {str(e)}")


@router.post("/api/uploads/{upload_id}/save-workspace")
async def save_workspace_layout(upload_id: str, request: Request, parquet_path: str = Depends(get_valid_dataset)):
    payload = await request.json()
    _save_bounded_cache_list(upload_id, "workspace_layout", payload.get("layout_json", []))
    database.set_upload_processed_at(upload_id)
    return {"status": "success"}


@router.get("/api/uploads/{upload_id}/workspace")
async def get_workspace_layout(upload_id: str, parquet_path: str = Depends(get_valid_dataset)):
    layout_data = database.get_parsed_cache(upload_id, "workspace_layout", default=[])

    prof_obj = database.get_parsed_cache(upload_id, "profiler_cache")
    if isinstance(prof_obj, dict):
        cols_schema = prof_obj.get("columns", {})
    else:
        df = await run_in_threadpool(pd.read_parquet, parquet_path)
        cols_schema = {}
        for col in df.columns:
            if re.match(r"^unnamed:\s*\d+$", str(col).strip(), re.I):
                continue
            s = df[col]
            nunique = int(s.nunique())
            cols_schema[col] = {
                "column_type": detect_column_type(s),
                "nunique": nunique,
                "is_constant": bool(nunique <= 1),}

    return {
        "status": "success",
        "columns": cols_schema,
        "layout_json": layout_data}

@router.post("/api/drilldown")
async def drilldown_analysis(payload: config.DrillDownRequest, current_user: str = Depends(auth.get_current_user)):
    if not payload.keyword.strip():
        raise HTTPException(status_code=400, detail="Keyword cannot be empty.")
    parquet_path = _check_ownership(payload.upload_id, current_user)
    try:
        df = pd.read_parquet(parquet_path, columns=[payload.text_col, payload.target_col]).dropna()

        tokens = config.extract_meaningful_words(payload.keyword, apply_lemmatization=False)
        if not tokens:
            tokens = [payload.keyword]
        pattern = "|".join(re.escape(t) for t in tokens)

        mask = df[payload.text_col].astype(str).str.contains(pattern, case=False, regex=True, na=False)
        filtered_df = df[mask]

        top_counts = filtered_df[payload.target_col].value_counts().head(config.MAX_CHART_BUCKETS)
        total_target_vals = filtered_df[payload.target_col].nunique()

    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Could not compute drilldown: {str(e)}")

    return {
        "type": "bar",
        "keyword": payload.keyword,
        "labels": [str(x) for x in top_counts.index.tolist()],
        "values": [int(v) for v in top_counts.values],
        "total_matches": len(filtered_df),
        "total_target_values": total_target_vals,
        "shown_target_values": len(top_counts),
    }


# ---------------- Saved Insights (Notes) ----------------

@router.post("/api/insight")
async def add_insight(payload: config.InsightRequest, current_user: str = Depends(auth.get_current_user)):
    """User note saved in database"""
    _check_ownership(payload.upload_id, current_user)
    database.save_insight(payload.upload_id, payload.chart_type, payload.note)
    database.set_upload_processed_at(payload.upload_id)
    return {"status": "saved"}

@router.get("/api/insight/{upload_id}")
async def fetch_insights(upload_id: str, parquet_path: str = Depends(get_valid_dataset)):
    insights = database.get_insights(upload_id)
    return {"insights": insights}

@router.get("/api/insights/all")
async def fetch_all_insights(current_user: str = Depends(auth.get_current_user)):
    """Global view ke liye saare datasets ke notes."""
    insights = database.get_all_user_insights(current_user)
    return {"status": "success", "insights": insights}


@router.put("/api/insight/{insight_id}")
async def edit_insight(insight_id: int, payload: dict = Body(...), current_user: str = Depends(auth.get_current_user)):
    note = str(payload.get("note", "")).strip()[:8000]
    if not note:
        raise HTTPException(status_code=400, detail="Note cannot be empty.")
    if not database.update_insight(insight_id, current_user, note):
        raise HTTPException(status_code=404, detail="Insight not found or unauthorized.")
    return {"status": "success"}


@router.delete("/api/insight/{insight_id}")
async def delete_insight(insight_id: int, current_user: str = Depends(auth.get_current_user)):
    deleted = database.delete_insight(insight_id, current_user)
    if not deleted:
        raise HTTPException(status_code=404, detail="Insight not found or unauthorized.")
    return {"status": "success"}
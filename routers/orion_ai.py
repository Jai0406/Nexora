import re
import json
import logging
from collections import Counter
import numpy as np
import pandas as pd
from sklearn.metrics.pairwise import cosine_distances
from fastapi import APIRouter, Request, HTTPException, Depends, Query
from starlette.concurrency import run_in_threadpool

from utils import (
    limiter,
    _save_bounded_cache_list,
    _check_ownership,
    ai_quota,
    get_valid_dataset
)
from sentiment_engine import (
    _get_sentiment_lock,
    _mask_pii,
    _text_fp,
    _fp_digest,
    _file_sig,
    _get_vader_scores,
    _get_bucket_embeddings,
    _infer_text_only_profile,
    _assign_hierarchical_clusters,
    _extract_full_ctfidf,
    _match_clusters_one_to_one,
    _strip_internal_signatures,
)
from profiler import get_basic_stats, get_column_profile, detect_column_type
import database
import auth
import ai
import config

router = APIRouter()

def _infer_lightweight_schema(parquet_path: str) -> dict:
    df = pd.read_parquet(parquet_path)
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
    return cols_schema


def _prepare_orion_story_profile(columns_profile: dict, max_full_cols: int = 30) -> dict:
    """Keeps top-5 TF-IDF sentiment drivers for free_text columns and trims wide schemas for Orion Story."""
    ranked_cols = sorted(
        columns_profile.items(),
        key=lambda item: (
            1 if item[1].get("column_type") == "free_text" else 0,
            item[1].get("priority_score", 0),
        ),
        reverse=True,
    )

    prepared = {}
    for col, info in ranked_cols[:max_full_cols]:
        col_copy = dict(info)
        if col_copy.get("column_type") == "free_text":
            sent_kw = col_copy.pop("sentiment_keywords", {})
            col_copy.pop("top_keywords", None)
            col_copy["top_drivers"] = {
                mode: [
                    w["word"]
                    for w in sorted(sent_kw.get(mode, []), key=lambda x: x.get("tfidf_score", 0), reverse=True)[:5]
                ]
                for mode in ("positive", "negative", "neutral")
                if sent_kw.get(mode)
            }
        elif col_copy.get("column_type") == "categorical" and "top_values" in col_copy:
            col_copy["top_values"] = col_copy["top_values"][:5]
        prepared[col] = col_copy

    if len(ranked_cols) > max_full_cols:
        prepared["_other_columns_overview"] = [
            f"{col} ({info.get('column_type')}, nulls: {info.get('null_pct', 0)}%)"
            for col, info in ranked_cols[max_full_cols:]
        ]

    return prepared


# ---------------- Orion AI Analyst ----------------

@router.get("/api/uploads/{upload_id}/orion-init")
async def get_orion_init(
    upload_id: str,
    skip_schema: bool = Query(False),
    current_user: str = Depends(auth.get_current_user),
    parquet_path: str = Depends(get_valid_dataset)):
    cols_schema = {}
    if not skip_schema:
        prof_obj = database.get_parsed_cache(upload_id, "profiler_cache")
        if isinstance(prof_obj, dict):
            cols_schema = prof_obj.get("columns", {})
        else:
            cols_schema = await run_in_threadpool(_infer_lightweight_schema, parquet_path)
    messages = database.get_parsed_cache(upload_id, "orion_session", default=[])

    return {
        "status": "success",
        "upload_id": upload_id,
        "columns": cols_schema,
        "messages": messages if isinstance(messages, list) else [],
        "was_newly_profiled": False,
        "used_today": database.count_ai_usage_today(current_user),
        "daily_quota": config.DAILY_AI_LIMIT
    }


@router.post("/api/uploads/{upload_id}/save-orion")
async def save_orion_session(upload_id: str, request: Request, parquet_path: str = Depends(get_valid_dataset)):
    payload = await request.json()
    _save_bounded_cache_list(upload_id, "orion_session", payload.get("messages_json", []))
    database.set_upload_processed_at(upload_id)
    return {"status": "success"}

@router.post("/api/ai/story")
@limiter.limit("5/minute")
def orion_summary(payload: config.AISummaryRequest, request: Request, current_user: str = Depends(auth.get_current_user)):
    parquet_path = _check_ownership(payload.upload_id, current_user)

    cached = database.get_parsed_cache(payload.upload_id, "executive_summary")
    if cached:
        return {"status": "success", "source": "cache", "data": cached}

    with ai_quota(current_user, "orion_story", payload.upload_id):
        try:
            prof_obj = database.get_parsed_cache(payload.upload_id, "profiler_cache")

            if isinstance(prof_obj, dict) and prof_obj.get("stats") and prof_obj.get("columns"):
                stats = prof_obj["stats"]
                columns_profile = prof_obj["columns"]
            else:
                df = pd.read_parquet(parquet_path)
                stats = get_basic_stats(df)
                columns_profile = get_column_profile(
                    df, vader_fn=lambda col, texts: _get_vader_scores(payload.upload_id, col, texts)
                )

            prepared_profile = _prepare_orion_story_profile(columns_profile)
            ai_response = ai.generate_dataset_narrative(stats, prepared_profile)

            database.save_ai_cache(payload.upload_id, "executive_summary", json.dumps(ai_response))
            return {"status": "success", "source": "orion", "data": ai_response}
        except Exception:
            logging.exception("orion_story failed")
            raise HTTPException(status_code=500, detail="Orion failed to generate summary.")


@router.post("/api/ai/nl-query")
@limiter.limit("15/minute")
def orion_nl_query(payload: config.AINLQueryRequest, request: Request, current_user: str = Depends(auth.get_current_user)):
    parquet_path = _check_ownership(payload.upload_id, current_user)

    with ai_quota(current_user, "orion_nl_query", payload.upload_id):
        try:
            prof_obj = database.get_parsed_cache(payload.upload_id, "profiler_cache")
            columns_profile = prof_obj.get("columns", {}) if isinstance(prof_obj, dict) else None

            if not columns_profile:
                df_schema_only = pd.read_parquet(parquet_path, engine="pyarrow")
                columns_profile = {}
                for col in df_schema_only.columns:
                    if re.match(r"^unnamed:\s*\d+$", str(col).strip(), re.I):
                        continue
                    s = df_schema_only[col]
                    c_type = "categorical"
                    if pd.api.types.is_numeric_dtype(s):
                        c_type = "numeric"
                    elif pd.api.types.is_bool_dtype(s):
                        c_type = "boolean"
                    columns_profile[col] = {"column_type": c_type}

            config_json = ai.nl_to_groupby_config(payload.query, columns_profile)
            grp_col = config_json.get("group_col")
            agg_col = config_json.get("agg_col")

            if not grp_col or grp_col not in columns_profile:
                raise HTTPException(status_code=400, detail=f"Could not match column '{grp_col}'. Please mention an exact column name.")
            if config_json.get("agg_func") == "count" or not agg_col or agg_col not in columns_profile:
                if config_json.get("agg_func") != "count" and agg_col and agg_col not in columns_profile:
                    config_json["agg_func"] = "count"
                config_json["agg_col"] = ""
            return {"status": "success", "config": config_json}
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(status_code=500, detail="Orion failed to parse query.")


# ---------------- SentimentIQ ----------------

@router.post("/api/sentiment-iq/insights")
def get_sentiment_iq_clusters(payload: config.SentimentIQRequest, current_user: str = Depends(auth.get_current_user)):
    """Stage 1-3 (FREE, Zero LLM): Full VADER filter -> Bucket float16 embeddings -> Dual HDBSCAN -> Full c-TF-IDF."""
    parquet_path = _check_ownership(payload.upload_id, current_user)
    key = f"sentiment_v2:{payload.column}:{payload.sentiment_type}"
    lock = _get_sentiment_lock(f"{payload.upload_id}:{key}")

    with lock:
        old_report = database.get_parsed_cache(payload.upload_id, key)
        if not isinstance(old_report, dict):
            old_report = None

        src_sig = _file_sig(parquet_path)
        if old_report and old_report.get("_src_sig") == src_sig:
            return _strip_internal_signatures(old_report)

        try:
            df = pd.read_parquet(parquet_path, columns=[payload.column]).dropna()
            text_series = df[payload.column].astype(str).tolist()
            text_fp = _text_fp(text_series)
            scores = _get_vader_scores(payload.upload_id, payload.column, text_series, text_fp)

            if payload.sentiment_type == "negative":
                mask = scores <= -0.05
            elif payload.sentiment_type == "positive":
                mask = scores >= 0.05
            else:
                mask = (scores > -0.05) & (scores < 0.05)

            filtered_indices = np.where(mask)[0]
            filtered_texts = [text_series[i] for i in filtered_indices]
            matched_count = len(filtered_texts)
            if matched_count == 0:
                raise ValueError(f"No {payload.sentiment_type} reviews matched in this data.")

            bucket_fp = text_fp[filtered_indices]
            bucket_digest = _fp_digest(bucket_fp)
            if old_report and old_report.get("_fp_digest") == bucket_digest:
                old_report["_src_sig"] = src_sig
                database.save_ai_cache(payload.upload_id, key, json.dumps(old_report))
                return _strip_internal_signatures(old_report)

            bucket_embeddings = _get_bucket_embeddings(
                payload.upload_id, payload.column, payload.sentiment_type, filtered_texts, bucket_fp
            )

            assigned_parent, assigned_sub, parent_cents, _, sub_to_parent, scatter_pts = _assign_hierarchical_clusters(bucket_embeddings)

            parent_ctfidf = _extract_full_ctfidf(filtered_texts, assigned_parent, top_n=12)
            sub_ctfidf = _extract_full_ctfidf(filtered_texts, assigned_sub, top_n=10)

            parent_counts = Counter(int(x) for x in assigned_parent if x >= 0)
            sorted_parent_ids = [cid for cid, _ in parent_counts.most_common()]

            parent_subgroups = {pid: [] for pid in sorted_parent_ids}
            for sid, pid in sub_to_parent.items():
                if pid not in parent_subgroups:
                    continue
                s_idx = np.where(assigned_sub == sid)[0]
                if len(s_idx) == 0:
                    continue
                s_kws = sub_ctfidf.get(sid, [])
                s_label = " • ".join(w["word"].title() for w in s_kws[:3]) if s_kws else f"Sub-group #{len(parent_subgroups[pid]) + 1}"
                parent_subgroups[pid].append({
                    "sub_id": int(sid),
                    "title": s_label,
                    "size": int(len(s_idx)),
                    "percentage": round((len(s_idx) / matched_count) * 100, 1),
                    "top_words": s_kws,
                    "sample_reviews": [filtered_texts[i][:300] for i in s_idx[:4]]
                })

            for pid in parent_subgroups:
                parent_subgroups[pid].sort(key=lambda x: x["size"], reverse=True)

            all_built_clusters = []
            for idx_num, pid in enumerate(sorted_parent_ids, start=1):
                p_idx = np.where(assigned_parent == pid)[0]
                dist = cosine_distances(bucket_embeddings[p_idx], parent_cents[pid:pid + 1]).ravel()
                reps = [filtered_texts[i][:300] for i in p_idx[np.argsort(dist)[:4]]]
                kw_list = parent_ctfidf.get(pid, [])
                top_terms = [w["word"] for w in kw_list[:5]]
                auto_label = " • ".join(w.title() for w in top_terms[:3]) if top_terms else f"Semantic Group #{idx_num}"

                all_built_clusters.append({
                    "raw_id": int(pid),
                    "cluster_id": f"Cluster_{pid}",
                    "title": auto_label,
                    "insight": f"Dominant phrases: {', '.join(top_terms)}." if top_terms else "Semantic cluster detected.",
                    "is_ai_named": False,
                    "size": int(len(p_idx)),
                    "percentage": round((len(p_idx) / matched_count) * 100, 1),
                    "top_words": kw_list,
                    "sub_clusters": parent_subgroups.get(pid, []),
                    "sample_reviews": reps,
                    "_sig_centroid": np.round(parent_cents[pid], 5).tolist(),
                })

            if not all_built_clusters:
                k = min(5, matched_count)
                pick = np.random.default_rng(42).choice(matched_count, k, replace=False)
                kw_list = parent_ctfidf.get(-1, [])
                all_built_clusters = [{
                    "raw_id": 0,
                    "cluster_id": "Cluster_0",
                    "title": " • ".join(w["word"].title() for w in kw_list[:3]) or "General Feedback",
                    "insight": f"Dominant phrases: {', '.join(w['word'] for w in kw_list[:5])}." if kw_list else "General feedback group.",
                    "is_ai_named": False,
                    "size": matched_count,
                    "percentage": 100.0,
                    "top_words": kw_list,
                    "sub_clusters": [],
                    "sample_reviews": [filtered_texts[i][:300] for i in pick],
                    "_sig_centroid": np.round(bucket_embeddings.mean(axis=0), 5).tolist(),
                }]

            main_clusters = all_built_clusters[:6]
            minor_themes = all_built_clusters[6:]

            ref_data = old_report
            if not ref_data:
                ref_data = database.get_parsed_cache(payload.upload_id, f"sentiment_ref:{payload.column}:{payload.sentiment_type}", default={})
            ref_clusters = ref_data.get("clusters", []) if isinstance(ref_data, dict) else []
            matched_ref = _match_clusters_one_to_one(main_clusters, ref_clusters)
            for idx_c, old_c in matched_ref.items():
                main_clusters[idx_c]["title"] = old_c["title"]
                main_clusters[idx_c]["insight"] = old_c.get("insight", main_clusters[idx_c]["insight"])
                main_clusters[idx_c]["is_ai_named"] = True

            restored_story = None
            if (matched_ref and len(matched_ref) == len(main_clusters)
                    and isinstance(ref_data, dict) and ref_data.get("insights")):
                old_n = max(1, int(ref_data.get("matched_count") or 1))
                if abs(matched_count - old_n) / old_n <= 0.12:
                    restored_story = ref_data["insights"]

            noise_idx = np.where(assigned_parent == -1)[0]
            noise_size = int(len(noise_idx)) if sorted_parent_ids else 0
            noise_pct = round((noise_size / matched_count) * 100, 1) if noise_size else 0.0
            noise_reps = [filtered_texts[i][:300] for i in noise_idx[:4]] if noise_size > 0 else []

            zero_pct = round(float((scores[filtered_indices] == 0.0).mean()) * 100, 1) if matched_count else 0.0

            result_to_store = {
                "status": "success",
                "source": "local_umap_hdbscan",
                "matched_count": matched_count,
                "zero_lexicon_pct": zero_pct,
                "clusters": main_clusters,
                "minor_themes": minor_themes,
                "other": {
                    "size": noise_size,
                    "percentage": noise_pct,
                    "top_words": parent_ctfidf.get(-1, []),
                    "sample_reviews": noise_reps
                },
                "scatter_points": scatter_pts,
                "insights": restored_story,
                "restored_from_cache": bool(matched_ref),
                "_fp_digest": bucket_digest,
                "_src_sig": src_sig,
            }
            if restored_story:
                result_to_store["source"] = "orion_voc"
            database.save_ai_cache(payload.upload_id, key, json.dumps(result_to_store))
            return _strip_internal_signatures(result_to_store)

        except HTTPException:
            raise
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        except Exception:
            logging.exception("SentimentIQ Clustering failed")
            raise HTTPException(status_code=500, detail="SentimentIQ Clustering failed.")


@router.post("/api/sentiment-iq/orion-advice")
@limiter.limit("5/minute")
def generate_sentiment_orion_advice(
    payload: config.SentimentIQRequest,
    request: Request,
    current_user: str = Depends(auth.get_current_user)
):
    """Stage 4 (MANUAL Orion Button): Masks PII, calls LLM once for titles + story, sets is_ai_named=True."""
    _check_ownership(payload.upload_id, current_user)
    key = f"sentiment_v2:{payload.column}:{payload.sentiment_type}"
    stored = database.get_parsed_cache(payload.upload_id, key)
    if not isinstance(stored, dict):
        raise HTTPException(status_code=400, detail="Run cluster grouping first before asking Orion.")

    cluster_payload = stored.get("clusters", [])
    llm_targets = [
        {
            "cluster_id": p["cluster_id"],
            "size": p["size"],
            "percentage": p["percentage"],
            "top_keywords": [w["word"] for w in p.get("top_words", [])[:6]],
            "sample_reviews": [_mask_pii(r) for r in p.get("sample_reviews", [])[:3]],
        }
        for p in cluster_payload
    ]

    with ai_quota(current_user, "sentiment_iq", payload.upload_id):
        try:
            insights_json = ai.generate_nlp_insights(payload.sentiment_type, llm_targets)
            titles = {c.get("cluster_id"): c for c in insights_json.get("clusters", [])}
            for p in cluster_payload:
                t = titles.get(p["cluster_id"], {})
                if t.get("title"):
                    p["title"] = t["title"]
                    p["is_ai_named"] = True
                if t.get("insight"):
                    p["insight"] = t["insight"]

            stored["clusters"] = cluster_payload
            stored["insights"] = {k: v for k, v in insights_json.items() if k != "clusters"}
            stored["source"] = "orion_voc"
            database.save_ai_cache(payload.upload_id, key, json.dumps(stored))
            return _strip_internal_signatures(stored)
        except Exception:
            logging.exception("SentimentIQ Orion advice failed")
            raise HTTPException(status_code=500, detail="Orion failed to generate VoC advice.")


@router.post("/api/uploads/{upload_id}/save-sentiment")
async def save_sentiment_session_api(upload_id: str, request: Request, current_user: str = Depends(auth.get_current_user)):
    _check_ownership(upload_id, current_user)
    payload = await request.json()
    database.save_ai_cache(upload_id, "sentiment_session", json.dumps(payload.get("session_meta", {"saved": True})))
    database.set_upload_processed_at(upload_id)
    return {"status": "success", "message": "SentimentIQ session saved"}


@router.get("/api/uploads/{upload_id}/sentiment-init")
async def get_sentiment_init(
    upload_id: str,
    skip_profile: bool = Query(False),
    current_user: str = Depends(auth.get_current_user),
    parquet_path: str = Depends(get_valid_dataset)):
    meta = database.get_upload_meta(upload_id) or {}
    cols_data = {}
    sent_cols = None

    if not skip_profile:
        prof_obj = database.get_parsed_cache(upload_id, "profiler_cache")
        if isinstance(prof_obj, dict):
            cols_data = prof_obj.get("columns", {})
            sent_cols = prof_obj.get("sentiment_columns")
        else:
            cols_data = await run_in_threadpool(_infer_text_only_profile, parquet_path, upload_id)

    return {
        "status": "success",
        "filename": meta.get("filename"),
        "columns": cols_data,
        "sentiment_columns": sent_cols,
        "saved_session": database.get_parsed_cache(upload_id, "sentiment_session"),
        "used_today": database.count_ai_usage_today(current_user),
        "daily_quota": config.DAILY_AI_LIMIT,
    }
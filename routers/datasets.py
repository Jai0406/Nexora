import os
import re
import io
import uuid
import json
import logging
import numpy as np
import pandas as pd
from fastapi import APIRouter, UploadFile, File, Request, HTTPException, Depends, Query
from fastapi.responses import FileResponse
from starlette.concurrency import run_in_threadpool
from utils import (
    TEMP_DIR,
    _cache_load,
    _check_ownership,
    delete_upload_files,
    _build_profile_payload,
    get_valid_dataset)
from sentiment_engine import _prune_sentiment_after_apply
import database
import auth
import config

router = APIRouter()

def _read_csv_bytes(b: bytes) -> pd.DataFrame:
    for enc in ("utf-8-sig", "cp1252", "latin-1"):
        try:
            return pd.read_csv(io.BytesIO(b), encoding=enc)
        except UnicodeDecodeError:
            continue
    raise ValueError("Unsupported file encoding")

def _make_parquet_safe(df: pd.DataFrame) -> pd.DataFrame:
    df.columns = df.columns.astype(str)
    unnamed_cols = [c for c in df.columns if re.match(r"^unnamed:\s*\d+$", c.strip(), re.I)]
    if unnamed_cols:
        df = df.drop(columns=unnamed_cols)
    for c in df.select_dtypes(include="object").columns:
        if pd.api.types.infer_dtype(df[c], skipna=True).startswith("mixed"):
            df[c] = df[c].astype("string").where(df[c].notna())
    return df


def _ingest(content: bytes, filename: str, parquet_path: str) -> pd.DataFrame:
    name = filename.lower()
    if name.endswith(".csv"):
        df = _read_csv_bytes(content)
    elif name.endswith(".xlsx"):
        df = pd.read_excel(io.BytesIO(content), engine="openpyxl")
    else:
        raise ValueError("Invalid format. Please upload a .csv or .xlsx file.")
    df = _make_parquet_safe(df)
    df.to_parquet(parquet_path, engine="pyarrow")
    return df


def _get_original_path(upload_id: str) -> str:
    path = os.path.join(TEMP_DIR, f"{upload_id}.parquet")
    if os.path.exists(path):
        return path
    meta = database.get_upload_meta(upload_id)
    src_id = meta.get("source_upload_id") if meta else None
    if src_id:
        src_path = os.path.join(TEMP_DIR, f"{src_id}.parquet")
        if os.path.exists(src_path):
            return src_path
    raise HTTPException(status_code=404, detail="Original file missing.")


def apply_pipeline(df: pd.DataFrame, steps: list) -> tuple:
    applied_steps = []
    skipped_steps = []

    for step in steps:
        op_name = step.get("op")
        params = step.get("params", {})
        handler = config.OPERATION_HANDLERS.get(op_name)

        if not handler:
            skipped_steps.append({"step": step, "reason": f"Unknown operation: {op_name}"})
            continue
        try:
            df = handler(df, params)
            applied_steps.append(step)
        except Exception as e:
            skipped_steps.append({"step": step, "reason": str(e)})
    return df, applied_steps, skipped_steps


@router.post("/upload")
async def upload_file(
    file: UploadFile = File(...),
    compute_profile: bool = Query(True),
    current_user: str = Depends(auth.get_current_user)
):
    file_size = 0
    content_bytes = bytearray()
    while chunk := await file.read(1024 * 1024):
        file_size += len(chunk)
        if file_size > config.MAX_FILE_SIZE:
            raise HTTPException(status_code=413, detail="File size exceeds 50MB limit.")
        content_bytes.extend(chunk)

    raw_name = os.path.basename(file.filename or "upload")[:120]
    safe_name = database.get_unique_filename(current_user, raw_name)
    upload_id = str(uuid.uuid4())
    parquet_path = os.path.join(TEMP_DIR, f"{upload_id}.parquet")

    try:
        df = await run_in_threadpool(_ingest, bytes(content_bytes), safe_name, parquet_path)
        actual_size = os.path.getsize(parquet_path)
        database.save_upload_owner(upload_id, current_user, safe_name, actual_size)

        if not compute_profile:
            return {"status": "success", "upload_id": upload_id, "filename": safe_name, "stats": {}, "columns": {}, "charts": {}}

        profile_payload = await run_in_threadpool(_build_profile_payload, df, True, upload_id)
        return {"status": "success", "upload_id": upload_id, "filename": safe_name, **profile_payload}

    except Exception as e:
        delete_upload_files(upload_id)
        database.delete_upload_record(upload_id)
        logging.exception("upload failed")
        raise HTTPException(status_code=400, detail=f"Failed to process file: {str(e)}")


@router.get("/api/my-uploads")
async def get_my_uploads(current_user: str = Depends(auth.get_current_user)):
    uploads = database.get_user_uploads(current_user)
    for u in uploads:
        uid = u['upload_id']
        path = os.path.join(TEMP_DIR, f"{uid}.parquet")
        cleaned_path = os.path.join(TEMP_DIR, f"{uid}_cleaned.parquet")

        try:
            u['size_mb'] = round(os.path.getsize(path) / (1024 * 1024), 2)
        except OSError:
            u['size_mb'] = 0.0

        u['is_cleaned'] = os.path.exists(cleaned_path)
        u['is_cached'] = bool(database.get_ai_cache(uid, "profiler_cache"))
        u['has_workspace'] = bool(database.get_ai_cache(uid, "workspace_layout"))
        u['has_orion'] = bool(database.get_ai_cache(uid, "orion_session"))
        u['has_sentiment'] = bool(database.get_ai_cache(uid, "sentiment_session"))

    return {"status": "success", "uploads": uploads}


@router.get("/api/storage")
async def get_storage_status(current_user: str = Depends(auth.get_current_user)):
    total_bytes = database.get_user_storage_bytes(current_user)
    quota_bytes = config.TEMP_STORAGE_QUOTA_GB * (1024 ** 3)
    return {
        "used_bytes": total_bytes,
        "used_gb": round(total_bytes / (1024 ** 3), 4),
        "quota_gb": config.TEMP_STORAGE_QUOTA_GB,
        "percent_used": round(total_bytes / quota_bytes * 100, 2) if quota_bytes else 0,
    }


@router.post("/api/rename")
async def rename_dataset(request: Request, current_user: str = Depends(auth.get_current_user)):
    data = await request.json()
    upload_id = data.get("upload_id")
    new_name = data.get("new_name")

    if not upload_id or not new_name:
        raise HTTPException(status_code=400, detail="Missing data")

    _check_ownership(upload_id, current_user)
    database.rename_upload(upload_id, new_name)
    database.set_upload_processed_at(upload_id)
    return {"status": "success", "message": "File renamed"}


@router.post("/api/purge")
async def purge_upload(payload: config.PurgeRequest, current_user: str = Depends(auth.get_current_user)):
    """Deletes own file (and cascades any outgoing shares) or removes a shared shortcut."""
    _check_ownership(payload.upload_id, current_user)
    delete_upload_files(payload.upload_id)
    child_ids = database.delete_upload_record(payload.upload_id) or []
    for cid in child_ids:
        delete_upload_files(cid)
    return {"status": "purged"}


@router.post("/api/uploads/{upload_id}/save-session")
async def save_session(upload_id: str, request: Request, parquet_path: str = Depends(get_valid_dataset)):
    payload = await request.json()
    profile_json = payload.get("profile_json")
    if profile_json:
        database.save_ai_cache(upload_id, "profiler_cache", json.dumps(profile_json))
        database.set_upload_processed_at(upload_id)
    return {"status": "success", "message": "Session saved permanently"}

@router.post("/api/uploads/{upload_id}/discard")
async def discard_session(
    upload_id: str,
    feature: str = Query("profiler", description="profiler, workspace, processing, sentiment, or all"),
    parquet_path: str = Depends(get_valid_dataset)):
    
    allowed_features = {"profiler", "workspace", "processing", "orion", "sentiment", "all"}
    if feature not in allowed_features:
        raise HTTPException(status_code=400, detail=f"Invalid feature. Must be one of {sorted(allowed_features)}")
    if feature != "processing":
        database.discard_session_data(upload_id, feature=feature)
    return {"status": "success", "feature": feature, "message": f"Unsaved {feature} session data discarded."}

@router.get("/api/uploads/{upload_id}/profile")
async def get_upload_profile(upload_id: str, parquet_path: str = Depends(get_valid_dataset)):
    orion_data = database.get_parsed_cache(upload_id, "executive_summary")

    data = database.get_parsed_cache(upload_id, "profiler_cache")
    if isinstance(data, dict):
        data["source"] = "cache"
        data["orion_cached"] = orion_data
        return data

    df = await run_in_threadpool(pd.read_parquet, parquet_path)
    profile_payload = await run_in_threadpool(_build_profile_payload, df, True, upload_id)
    return {
        "status": "success",
        "upload_id": upload_id,
        "source": "computed",
        **profile_payload,
        "orion_cached": orion_data,}

@router.get("/api/uploads/{upload_id}/duplicates")
def get_duplicates_sample(upload_id: str, page: int = 1, parquet_path: str = Depends(get_valid_dataset)):
    try:
        df = pd.read_parquet(parquet_path)
        valid_cols = [c for c in df.columns if not re.match(r"^unnamed:\s*\d+$", str(c).strip(), re.I)]
        df = df[valid_cols]

        dupes = df[df.duplicated(keep=False)]
        total_dupes = int(df.duplicated().sum())

        sample_df = dupes.head(100).replace({np.nan: None})
        records = sample_df.to_dict(orient="records")

        return {
            "status": "success",
            "total_duplicates": total_dupes,
            "showing_sample": len(records),
            "data": records
        }
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Failed to fetch duplicates: {str(e)}")

@router.get("/api/uploads/{upload_id}/column-values/{col_name}")
def get_column_all_values(upload_id: str, col_name: str, parquet_path: str = Depends(get_valid_dataset)):
    try:
        df = pd.read_parquet(parquet_path, columns=[col_name])
        clean = df[col_name].dropna().astype(str)
        total_non_null = len(clean)
        vc = clean.value_counts().head(500)
        items = [
            {
                "rank": idx + 1,
                "value": str(val),
                "count": int(cnt),
                "pct": round((int(cnt) / total_non_null) * 100, 2) if total_non_null else 0
            }
            for idx, (val, cnt) in enumerate(vc.items())
        ]
        return {
            "status": "success",
            "column": col_name,
            "total_unique": int(clean.nunique()),
            "total_non_null": total_non_null,
            "items": items
        }
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Failed to load column values: {str(e)}")


@router.get("/api/uploads/{upload_id}/numeric-bin-values")
def get_numeric_bin_values(upload_id: str, col_name: str, min_val: float, max_val: float, parquet_path: str = Depends(get_valid_dataset)):
    try:
        df = pd.read_parquet(parquet_path, columns=[col_name])
        s = pd.to_numeric(df[col_name], errors="coerce").dropna()

        tol = 0.15
        mask = (s >= (min_val - tol)) & (s <= (max_val + tol))
        filtered_series = s[mask]

        total_in_bin = len(filtered_series)
        vc = filtered_series.value_counts().head(500)

        items = [
            {
                "rank": idx + 1,
                "value": str(int(val)) if float(val).is_integer() else str(round(float(val), 4)),
                "count": int(cnt),
                "pct": round((int(cnt) / total_in_bin) * 100, 2) if total_in_bin else 0
            }
            for idx, (val, cnt) in enumerate(vc.items())
        ]
        return {
            "status": "success",
            "column": col_name,
            "bin_range": f"{min_val} - {max_val}",
            "total_in_bin": total_in_bin,
            "items": items
        }
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Failed to load bin values: {str(e)}")


@router.post("/api/uploads/{upload_id}/export-comprehensive-pdf")
async def export_comprehensive_pdf(upload_id: str, parquet_path: str = Depends(get_valid_dataset)):
    try:
        df = await run_in_threadpool(pd.read_parquet, parquet_path)

        profile_data = database.get_parsed_cache(upload_id, "profiler_cache") or await run_in_threadpool(_build_profile_payload, df, False, upload_id)
        stats, columns_profile = profile_data.get("stats", {}), profile_data.get("columns", {})

        from visuals import generate_comprehensive_pdf_bytes
        pdf_bytes = await run_in_threadpool(generate_comprehensive_pdf_bytes, df, stats, columns_profile)

        pdf_filename = f"{upload_id}_comprehensive_report.pdf"
        pdf_path = os.path.join(TEMP_DIR, pdf_filename)

        with open(pdf_path, "wb") as f:
            f.write(pdf_bytes)

        return {
            "status": "success",
            "message": "Comprehensive PDF generated successfully.",
            "download_url": f"/api/download-pdf/{pdf_filename}"
        }
    except Exception as e:
        logging.exception("PDF generation failed")
        raise HTTPException(status_code=500, detail=f"Failed to generate PDF: {str(e)}")


@router.get("/api/download-pdf/{filename}")
async def download_pdf(filename: str, current_user: str = Depends(auth.get_current_user)):
    """Securely downloads the generated PDF from the TEMP_DIR."""
    file_path = os.path.join(TEMP_DIR, filename)
    if not os.path.exists(file_path) or not filename.endswith(".pdf"):
        raise HTTPException(status_code=404, detail="PDF File not found")
    return FileResponse(file_path, media_type="application/pdf", filename=filename)


# ---------------- Data Processing ----------------

@router.post("/api/data-processing/preview")
def preview_wrangling(payload: config.DataProcessingRequest, current_user: str = Depends(auth.get_current_user)):
    _check_ownership(payload.upload_id, current_user)
    parquet_path = _get_original_path(payload.upload_id)
    try:
        df = pd.read_parquet(parquet_path)
        original_rows = int(len(df))
        df_processed, applied, skipped = apply_pipeline(df, payload.steps)
        total_rows = int(len(df_processed))
        total_nulls = int(df_processed.isna().sum().sum())
        total_dupes = int(df_processed.duplicated().sum())

        df_preview = df_processed.head(500)
        records = df_preview.replace({np.nan: None}).to_dict(orient="records")
        columns_meta = [
            {
                "name": str(c),
                "dtype": str(df_processed[c].dtype),
                "nulls": int(df_processed[c].isna().sum())
            } for c in df_processed.columns
        ]

        return {
            "status": "success",
            "original_rows": original_rows,
            "total_rows": total_rows,
            "total_nulls": total_nulls,
            "total_dupes": total_dupes,
            "preview_data": records,
            "columns_meta": columns_meta,
            "applied_count": len(applied),
            "skipped_count": len(skipped),
            "skipped_details": skipped,
        }
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Failed to preview pipeline: {str(e)}")


@router.post("/api/data-processing/apply")
def apply_data_processing(payload: config.DataProcessingRequest, current_user: str = Depends(auth.get_current_user)):
    _check_ownership(payload.upload_id, current_user)
    parquet_path = _get_original_path(payload.upload_id)
    try:
        df = pd.read_parquet(parquet_path)
        df_final, applied, skipped = apply_pipeline(df, payload.steps)
        cleaned_path = os.path.join(TEMP_DIR, f"{payload.upload_id}_cleaned.parquet")

        tmp = cleaned_path + ".tmp"
        df_final.to_parquet(tmp, engine="pyarrow")
        os.replace(tmp, cleaned_path)

        total = os.path.getsize(parquet_path) + os.path.getsize(cleaned_path)
        database.set_upload_size(payload.upload_id, total)
        database.set_upload_processed_at(payload.upload_id)
        database.clear_ai_cache_for_upload(payload.upload_id)
        _prune_sentiment_after_apply(payload.upload_id, df_final)

        return {
            "status": "success",
            "message": "Data successfully processed and saved as active version.",
            "applied_count": len(applied),
            "skipped_count": len(skipped),
            "skipped_details": skipped}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to apply processing pipeline: {str(e)}")


@router.post("/api/data-processing/save")
async def save_wrangling_pipeline(payload: config.DataProcessingRequest, current_user: str = Depends(auth.get_current_user)):
    """Undo/Redo ya Tab change hone par state save karne ke liye."""
    _check_ownership(payload.upload_id, current_user)
    try:
        steps_str = json.dumps(payload.steps)
        database.save_wrangling_pipeline(payload.upload_id, steps_str)
        database.set_upload_processed_at(payload.upload_id)
        return {"status": "success", "message": "Pipeline state saved."}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Database error: {str(e)}")


@router.get("/api/data-processing/{upload_id}/pipeline")
def load_wrangling_pipeline(upload_id: str, parquet_path: str = Depends(get_valid_dataset)):
    steps_raw = database.get_wrangling_pipeline(upload_id)
    return {"status": "success", "upload_id": upload_id, "steps": _cache_load(steps_raw) if steps_raw else []}


# ---------------- Dataset Sharing ----------------

@router.post("/api/share")
async def share_dataset(payload: config.ShareDatasetRequest, current_user: str = Depends(auth.get_current_user)):
    _check_ownership(payload.upload_id, current_user)
    meta = database.get_upload_meta(payload.upload_id)
    if meta.get("source_upload_id"):
        raise HTTPException(status_code=400, detail="Only the original dataset owner can share this file.")

    target_raw = payload.recipient.strip().lstrip("@").strip()
    recipient_user = database.get_user_by_email(target_raw) or database.get_user(target_raw.lower())
    if not recipient_user:
        raise HTTPException(status_code=404, detail="No registered colleague found with that email or User ID.")
    if recipient_user["username"] == current_user:
        raise HTTPException(status_code=400, detail="You cannot share a dataset with yourself.")

    shared_filename = f"shared.{current_user}.{meta['filename']}"[:120]
    new_uid = str(uuid.uuid4())
    created = database.create_shared_upload(
        new_upload_id=new_uid,
        source_upload_id=payload.upload_id,
        sender_username=current_user,
        recipient_username=recipient_user["username"],
        shared_filename=shared_filename,
        include_profiler=payload.include_profiler,
        include_workspace=payload.include_workspace,
        include_orion=payload.include_orion)
    if not created:
        raise HTTPException(status_code=400, detail=f"Already shared with {recipient_user['username']}.")

    database.create_notification(
        recipient_user["username"],
        "New Dataset Shared",
        f"@{current_user} shared '{meta['filename']}' with you.",
        "fileManager"
    )
    rec_name = " ".join(filter(None, [recipient_user.get("first_name"), recipient_user.get("last_name")])) or recipient_user["username"]
    return {"status": "success", "message": f"File shared with {rec_name} (@{recipient_user['username']})."}


@router.get("/api/my-shares")
async def list_my_shares(current_user: str = Depends(auth.get_current_user)):
    shares = database.get_outgoing_shares(current_user)
    return {"status": "success", "shares": shares}


@router.delete("/api/share/{shared_upload_id}")
async def revoke_share(shared_upload_id: str, current_user: str = Depends(auth.get_current_user)):
    target_meta = database.get_upload_meta(shared_upload_id)
    revoked = database.revoke_shared_upload(shared_upload_id, current_user)
    if not revoked:
        raise HTTPException(status_code=404, detail="Shared access record not found.")
    delete_upload_files(shared_upload_id)
    if target_meta:
        database.create_notification(
            target_meta["owner_username"],
            "Shared Access Revoked",
            f"@{current_user} revoked your access to '{target_meta['filename']}'.",
            "fileManager"
        )
    return {"status": "success", "message": "Access revoked and colleague's shared session removed."}
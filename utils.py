import os
import time
import random
import json
import glob
import logging
import threading
from contextlib import contextmanager
import jwt
import pandas as pd
from slowapi import Limiter
from slowapi.util import get_remote_address
from fastapi import HTTPException, Depends, Request
import auth
from profiler import get_basic_stats, get_column_profile
from visuals import get_chart_data
import database
import mailer
import config

TEMP_DIR = config.TEMP_DIR
os.makedirs(TEMP_DIR, exist_ok=True)

def get_user_or_ip(request: Request) -> str:
    """Rate limit key: logged-in user ke liye username (JWT se), warna IP."""
    token = request.cookies.get(auth.COOKIE_NAME)
    if token:
        try:
            payload = jwt.decode(token, auth.SECRET_KEY, algorithms=[auth.ALGORITHM])
            username = payload.get("sub")
            if username:
                return f"user:{username}"
        except Exception:
            pass
    return f"ip:{get_remote_address(request)}"

limiter = Limiter(key_func=get_user_or_ip)

# Heavy ML/Clustering concurrency cap (max 2 parallel jobs)
SENTIMENT_SEMAPHORE = threading.Semaphore(2)

# Stepped Login Lockout with Random Jitter (in-memory)
_LOGIN_LOCKOUTS = {}
_LOGIN_LOCK = threading.Lock()
_MAX_FAILED_BEFORE_LOCK = 5

def _login_key(identifier: str, ip: str) -> str:
    return f"{identifier.strip().lower()}|{ip}"

def check_login_lockout(identifier: str, ip: str) -> bool:
    key = _login_key(identifier, ip)
    with _LOGIN_LOCK:
        entry = _LOGIN_LOCKOUTS.get(key)
        if not entry:
            return False
        if time.time() < entry["locked_until"]:
            return True
        # Lock expired; keep tier so repeat attacks get longer lockouts
        return False

def record_login_failure(identifier: str, ip: str):
    key = _login_key(identifier, ip)
    now = time.time()
    with _LOGIN_LOCK:
        entry = _LOGIN_LOCKOUTS.get(key, {"fails": 0, "tier": 0, "locked_until": 0.0})
        entry["fails"] += 1
        if entry["fails"] >= _MAX_FAILED_BEFORE_LOCK:
            entry["fails"] = 0
            entry["tier"] += 1
            if entry["tier"] == 1:
                delay = 60 + random.randint(0, 30)     # 1 - 1.5 min
            elif entry["tier"] == 2:
                delay = 180 + random.randint(0, 120)   # 3 - 5 min
            else:
                delay = 600 + random.randint(0, 300)   # 10 - 15 min
            entry["locked_until"] = now + delay
        _LOGIN_LOCKOUTS[key] = entry

def reset_login_lockout(identifier: str, ip: str):
    key = _login_key(identifier, ip)
    with _LOGIN_LOCK:
        _LOGIN_LOCKOUTS.pop(key, None)


def _cache_load(s):
    try:
        return json.loads(s)
    except (TypeError, ValueError):
        return s


def _save_bounded_cache_list(upload_id: str, feature_type: str, items: list):
    if not isinstance(items, list):
        raise HTTPException(status_code=400, detail="Payload must be a list.")
    serialized = json.dumps(items)
    if len(serialized.encode("utf-8")) > 512 * 1024:
        raise HTTPException(status_code=413, detail="Session payload exceeds 500KB limit.")
    database.save_ai_cache(upload_id, feature_type, serialized)


def _check_ownership(upload_id: str, current_user: str) -> str:
    meta = database.get_upload_meta(upload_id)
    if meta is None:
        raise HTTPException(status_code=404, detail="Upload not found or already purged.")
    if meta["owner_username"] != current_user:
        raise HTTPException(status_code=403, detail="You do not have access to this dataset.")

    # 1. User's own cleaned file (Copy-on-Write if colleague processed data)
    cleaned_path = os.path.join(TEMP_DIR, f"{upload_id}_cleaned.parquet")
    if os.path.exists(cleaned_path):
        return cleaned_path

    # 2. User's own original file
    original_path = os.path.join(TEMP_DIR, f"{upload_id}.parquet")
    if os.path.exists(original_path):
        return original_path

    # 3. Shared pointer fallback -> read owner's active parquet file
    src_id = meta.get("source_upload_id")
    if src_id:
        src_cleaned = os.path.join(TEMP_DIR, f"{src_id}_cleaned.parquet")
        if os.path.exists(src_cleaned):
            return src_cleaned
        src_orig = os.path.join(TEMP_DIR, f"{src_id}.parquet")
        if os.path.exists(src_orig):
            return src_orig

    raise HTTPException(status_code=404, detail="File missing on disk.")


def _delete_upload_embeddings(upload_id: str):
    # Clean cached .npy, .npz, and .hash sidecar files
    for pattern in (f"{upload_id}_*.np*", f"{upload_id}_*.hash*"):
        for cached_file in glob.glob(os.path.join(TEMP_DIR, pattern)):
            try:
                os.remove(cached_file)
            except FileNotFoundError:
                pass


def delete_upload_files(upload_id: str):
    """Sari parquet aur cached embeddings safely delete karne ke liye"""
    for name in (f"{upload_id}.parquet", f"{upload_id}_cleaned.parquet", f"{upload_id}_cleaned.parquet.tmp"):
        try:
            os.remove(os.path.join(TEMP_DIR, name))
        except FileNotFoundError:
            pass
    _delete_upload_embeddings(upload_id)


def _safe_finish(log_id, status):
    try:
        database.finish_ai_usage(log_id, status)
    except Exception:
        logging.exception("could not finalize ai usage log %s", log_id)


@contextmanager
def ai_quota(username, feature, upload_id=None):
    log_id = database.consume_ai_quota(username, feature, upload_id, limit=config.DAILY_AI_LIMIT)
    if log_id is None:
        raise HTTPException(status_code=429, detail="Daily AI limit reached or AI disabled by admin.")

    # Smart Cost Governance: Check if user just hit exactly 80% of their daily limit
    try:
        used_now = database.count_ai_usage_today(username)
        warning_threshold = max(1, int(config.DAILY_AI_LIMIT * 0.8))
        if used_now == warning_threshold:
            database.create_notification(
                username,
                "AI Usage Warning (80%)",
                f"You have used {used_now} of {config.DAILY_AI_LIMIT} daily AI queries.",
                "myUsage"
            )

            user_rec = database.get_user(username)
            if user_rec and user_rec.get("email"):
                threading.Thread(
                    target=mailer.send_quota_warning_email,
                    args=(user_rec["email"], username, used_now, config.DAILY_AI_LIMIT),
                    daemon=True
                ).start()
    except Exception:
        logging.warning("Could not trigger 80%% quota warning email")

    try:
        yield log_id
    except BaseException:
        _safe_finish(log_id, "failed")
        raise
    else:
        _safe_finish(log_id, "ok")


def _build_profile_payload(df: pd.DataFrame, include_charts: bool = True, upload_id: str = None) -> dict:
    from sentiment_engine import _get_vader_scores  # Local import avoids circular dependency

    stats = get_basic_stats(df)
    vader_fn = (lambda col, texts: _get_vader_scores(upload_id, col, texts)) if upload_id else None
    columns_profile = get_column_profile(df, vader_fn=vader_fn)
    payload = {"stats": stats, "columns": columns_profile}
    if include_charts:
        payload["charts"] = get_chart_data(df, columns_profile)
    return payload

def get_valid_dataset(upload_id: str, current_user: str = Depends(auth.get_current_user)) -> str:
    """URL path me aane wali upload_id ko route chalne se pehle verify karke parquet_path deta hai."""
    return _check_ownership(upload_id, current_user)
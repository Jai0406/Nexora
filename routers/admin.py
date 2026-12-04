import os
import re
import io
import time
import secrets
import datetime
import pandas as pd
from fastapi import APIRouter, HTTPException, Depends, Response, Query, Body
from utils import delete_upload_files
import database
import auth
import mailer
import config

router = APIRouter()

def generate_short_id(fname: str, lname: str) -> str:
    """Generates a unique 4-letter SAP-Style ID (e.g. jave, jaiv, jver). Numbers are a last resort."""
    f = re.sub(r'[^a-zA-Z]', '', fname).lower().ljust(2, 'x')
    l = re.sub(r'[^a-zA-Z]', '', lname).lower().ljust(2, 'x')

    combos = [
        f[:2] + l[:2],
        f[:3] + l[:1],
        f[:1] + l[:3],
        f[:2] + l[-2:],
        f[-2:] + l[:2],
    ]

    for combo in combos:
        if len(combo) == 4 and not database.get_user(combo):
            return combo

    base = f[:2] + l[:2]
    counter = 1
    while True:
        combo_num = f"{base}{counter}"
        if not database.get_user(combo_num):
            return combo_num
        counter += 1


@router.post("/api/admin/create-user")
def admin_create_user(payload: config.CreateUserRequest, admin_user: str = Depends(auth.get_current_admin_user)):
    new_user_id = generate_short_id(payload.first_name, payload.last_name)

    existing_user = database.get_user_by_email(payload.email)
    if existing_user:
        raise HTTPException(status_code=400, detail="Email is already registered to another account")

    dummy_hash = auth.hash_password(secrets.token_urlsafe(16))
    try:
        database.create_user(new_user_id, dummy_hash, payload.email)
        database.update_user_profile(new_user_id, {"first_name": payload.first_name, "last_name": payload.last_name})
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Database error: {str(e)}")

    setup_token = secrets.token_urlsafe(32)
    expires_at = time.time() + (24 * 3600)
    database.save_setup_token(setup_token, new_user_id, expires_at)

    BASE_URL = os.environ.get("APP_BASE_URL", "http://localhost:8000")
    setup_link = f"{BASE_URL}/set-password?token={setup_token}"

    print("\n" + "=" * 60)
    print(f"[DEV MODE] NEW SETUP LINK FOR {payload.first_name.upper()}:")
    print(f"{setup_link}")
    print("=" * 60 + "\n")

    email_sent, email_error = mailer.send_welcome_email(payload.email, payload.first_name, new_user_id, setup_link)

    message = f"Success! Analyst account created with User ID: {new_user_id.upper()}."
    message += " Setup link sent securely." if email_sent else f" Email NOT sent ({email_error})."

    return {"status": "success", "email_sent": email_sent, "message": message}


@router.delete("/api/admin/user/{target_username}")
async def admin_delete_user(target_username: str, admin_user: str = Depends(auth.get_current_admin_user)):
    existing_user = database.get_user(target_username)
    if not existing_user:
        raise HTTPException(status_code=404, detail="User not found")
    if target_username == admin_user:
        raise HTTPException(status_code=400, detail="You cannot delete your own admin account")

    orphaned_ids = database.delete_user(target_username)
    for uid in orphaned_ids:
        delete_upload_files(uid)
    return {"status": "success", "message": f"User '{target_username}' and {len(orphaned_ids)} uploads deleted permanently."}


@router.get("/api/admin/users")
def admin_list_users(admin_user: str = Depends(auth.get_current_admin_user)):
    """Returns all analysts with details + AI Status Light (Green/Amber/Red) + Storage."""
    analysts = database.get_all_analysts_overview()
    limit = config.DAILY_AI_LIMIT
    for a in analysts:
        used = a["used_today"]
        a["daily_limit"] = limit
        if not a["ai_enabled"] or used >= limit:
            a["ai_status"] = "locked"
        elif used >= int(limit * 0.8):
            a["ai_status"] = "warning"
        else:
            a["ai_status"] = "active"
    return {"status": "success", "users": analysts, "daily_limit": limit}


@router.put("/api/admin/user/{target_username}/org-profile")
def admin_update_employee_org(
    target_username: str,
    payload: dict = Body(...),
    admin_user: str = Depends(auth.get_current_admin_user)
):
    """Strict RBAC: Admin can ONLY edit Organizational fields (ADMIN_ORG_EDITABLE) of an employee."""
    existing = database.get_user(target_username)
    if not existing:
        raise HTTPException(status_code=404, detail="Employee not found")

    updates = {k: str(v).strip()[:200] for k, v in payload.items() if k in config.ADMIN_ORG_EDITABLE and v is not None}
    if not updates:
        raise HTTPException(status_code=400, detail="No valid organizational fields provided")

    database.update_user_profile(target_username, updates)
    return {"status": "success", "message": f"Organizational profile for '{target_username}' updated."}


@router.post("/api/admin/toggle-ai/{target_username}")
async def admin_toggle_ai(
    target_username: str,
    payload: config.ToggleAIRequest,
    admin_user: str = Depends(auth.get_current_admin_user)
):
    existing_user = database.get_user(target_username)
    if not existing_user:
        raise HTTPException(status_code=404, detail="User not found")

    database.toggle_user_ai(target_username, payload.enable)
    status_text = "enabled" if payload.enable else "disabled"
    database.create_notification(
        target_username,
        f"AI Access {status_text.capitalize()}",
        f"Your AI workspace access has been {status_text} by Admin.",
        "myUsage"
    )
    return {"status": "success", "message": f"AI access for {target_username} has been {status_text}."}


@router.get("/api/admin/usage-analytics")
def admin_usage_analytics(
    period: str = Query("today"),
    start_date: str = Query(None),
    end_date: str = Query(None),
    employee: str = Query("all"),
    admin_user: str = Depends(auth.get_current_admin_user)
):
    now = datetime.datetime.now(database.APP_TZ)
    start_utc, end_utc = None, None

    if period == "today":
        start_utc = database.day_start_utc_str()
    elif period == "week":
        start_dt = (now - datetime.timedelta(days=now.weekday())).replace(hour=0, minute=0, second=0, microsecond=0)
        start_utc = start_dt.astimezone(datetime.timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
    elif period == "month":
        start_dt = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        start_utc = start_dt.astimezone(datetime.timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
    elif period == "custom" and start_date:
        s_dt = datetime.datetime.strptime(start_date, "%Y-%m-%d").replace(tzinfo=database.APP_TZ)
        start_utc = s_dt.astimezone(datetime.timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
        if end_date:
            e_dt = (datetime.datetime.strptime(end_date, "%Y-%m-%d") + datetime.timedelta(days=1)).replace(tzinfo=database.APP_TZ)
            end_utc = e_dt.astimezone(datetime.timezone.utc).strftime("%Y-%m-%d %H:%M:%S")

    data = database.get_admin_usage_analytics(start_utc, end_utc, employee)
    return {"status": "success", "period": period, "employee": employee, **data}


@router.get("/api/admin/usage-export")
def admin_usage_export(
    period: str = Query("today"),
    start_date: str = Query(None),
    end_date: str = Query(None),
    employee: str = Query("all"),
    fmt: str = Query("csv"),
    admin_user: str = Depends(auth.get_current_admin_user)
):
    res = admin_usage_analytics(period, start_date, end_date, employee, admin_user)
    now = datetime.datetime.now(database.APP_TZ)
    today_str = now.strftime("%d-%m-%Y")

    def _fmt_dmy(d_str: str) -> str:
        try:
            return datetime.datetime.strptime(d_str, "%Y-%m-%d").strftime("%d-%m-%Y")
        except Exception:
            return d_str

    emp_prefix = employee.capitalize() if (employee and employee != "all") else "All"

    if period == "lifetime":
        period_tag = "lifetime_AI_data"
    elif period == "today":
        period_tag = f"{today_str}_AI_data"
    elif period == "week":
        week_num = min(4, (now.day - 1) // 7 + 1)
        week_start_dt = now - datetime.timedelta(days=now.weekday())
        week_start_str = week_start_dt.strftime("%d-%m-%Y")
        period_tag = f"Week-{week_num:02d}_{week_start_str}_to_{today_str}_AI_data"
    elif period == "month":
        month_name = now.strftime("%B_%Y")
        period_tag = f"{month_name}_AI_data"
    elif period == "custom" and start_date:
        s_dmy = _fmt_dmy(start_date)
        e_dmy = _fmt_dmy(end_date) if end_date else today_str
        period_tag = f"{s_dmy}_to_{e_dmy}_AI_data"
    else:
        period_tag = f"{period}_{today_str}_AI_data"

    base_filename = f"{emp_prefix}_{period_tag}"

    df_export = pd.DataFrame(res["logs"] if res["logs"] else res["summary"])
    if df_export.empty:
        df_export = pd.DataFrame([{"info": "No usage records found for the selected filter"}])

    if fmt.lower() == "xlsx":
        buf = io.BytesIO()
        with pd.ExcelWriter(buf, engine="openpyxl") as writer:
            pd.DataFrame(res["summary"]).to_excel(writer, index=False, sheet_name="Summary")
            pd.DataFrame(res["logs"]).to_excel(writer, index=False, sheet_name="Activity_Logs")
        buf.seek(0)
        return Response(
            content=buf.getvalue(),
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f'attachment; filename="{base_filename}.xlsx"'}
        )
    else:
        csv_bytes = df_export.to_csv(index=False).encode("utf-8")
        return Response(
            content=csv_bytes,
            media_type="text/csv",
            headers={"Content-Disposition": f'attachment; filename="{base_filename}.csv"'}
        )


@router.get("/api/admin/storage-governance")
def admin_storage_governance(stale_days: int = Query(30, ge=1), admin_user: str = Depends(auth.get_current_admin_user)):
    data = database.get_admin_storage_governance(stale_days=stale_days)
    data["system_quota_gb"] = config.TEMP_STORAGE_QUOTA_GB
    return {"status": "success", **data}


@router.post("/api/admin/storage/purge")
def admin_purge_storage(payload: dict = Body(...), admin_user: str = Depends(auth.get_current_admin_user)):
    """Supports single upload_id purge, employee-wide purge, or 1-click stale files purge."""
    mode = payload.get("mode", "single")

    if mode == "single":
        uid = payload.get("upload_id")
        if not uid:
            raise HTTPException(status_code=400, detail="Missing upload_id")
        target_ids = [uid]
    elif mode == "stale":
        stale_days = int(payload.get("stale_days", 30))
        gov = database.get_admin_storage_governance(stale_days=stale_days)
        target_ids = [f["upload_id"] for f in gov["files"] if f["is_stale"]]
    elif mode == "employee":
        uploads = database.get_user_uploads(payload.get("username"))
        target_ids = [u["upload_id"] for u in uploads]
    else:
        target_ids = []

    for uid in target_ids:
        delete_upload_files(uid)
        database.delete_upload_record(uid)

    return {
        "status": "success",
        "purged_count": len(target_ids),
        "message": f"Successfully deleted {len(target_ids)} dataset(s) and freed server space."
    }
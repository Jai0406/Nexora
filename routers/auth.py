import os
import html
import secrets
import time
from fastapi import APIRouter, Request, HTTPException, Depends, Response, Query, Body
from fastapi.templating import Jinja2Templates
from fastapi.responses import HTMLResponse
from fastapi.security import OAuth2PasswordRequestForm
from slowapi.util import get_remote_address
from utils import limiter, check_login_lockout, record_login_failure, reset_login_lockout
import database
import auth
import mailer
import config

router = APIRouter()
templates = Jinja2Templates(directory="templates")


@router.get("/", response_class=HTMLResponse)
async def home(request: Request):
    return templates.TemplateResponse(request, "index.html")


@router.post("/login")
@limiter.limit("30/minute")
async def login(request: Request, response: Response, form_data: OAuth2PasswordRequestForm = Depends()):
    client_ip = get_remote_address(request)
    if check_login_lockout(form_data.username, client_ip):
        raise HTTPException(status_code=429, detail="Too many attempts. Please try again later.")

    user = auth.authenticate_user(form_data.username, form_data.password)
    if not user:
        record_login_failure(form_data.username, client_ip)
        raise HTTPException(status_code=401, detail="Incorrect username or password")

    reset_login_lockout(form_data.username, client_ip)
    token = auth.create_access_token(user["username"])
    response.set_cookie(
        key=auth.COOKIE_NAME,
        value=token,
        httponly=True,
        secure=True,
        samesite="strict",
        max_age=auth.TOKEN_EXPIRE_HOURS * 3600,
    )
    return {"status": "success", "username": user["username"]}


@router.post("/logout")
async def logout(response: Response):
    response.delete_cookie(auth.COOKIE_NAME)
    return {"status": "logged out"}

@router.get("/api/me")
async def whoami(current_user: str = Depends(auth.get_current_user)):
    user = database.get_user(current_user)
    role = user.get("role", "analyst") if user else "analyst"
    return {"username": current_user, "role": role}

@router.get("/api/profile")
async def get_profile(current_user: str = Depends(auth.get_current_user)):
    user_data = database.get_user(current_user)
    if user_data:
        user_data.pop("hashed_password", None)
    support_email = os.environ.get("IT_SUPPORT_EMAIL", "ITsupport@nexora.com")
    return {"status": "success", "profile": user_data, "support_email": support_email}

@router.put("/api/profile")
def update_profile(payload: dict = Body(...), current_user: str = Depends(auth.get_current_user)):
    updates = {k: str(v).strip()[:200] for k, v in payload.items() if k in config.ANALYST_EDITABLE and v is not None}

    if "phone" in updates and updates["phone"] and not config.PHONE_RE.match(updates["phone"]):
        raise HTTPException(status_code=400, detail="Invalid phone number format")
    if not updates:
        raise HTTPException(status_code=400, detail="Nothing to update")
    database.update_user_profile(current_user, updates)
    return {"status": "success", "message": "Profile updated successfully"}

@router.get("/set-password", response_class=HTMLResponse)
def set_password_page(request: Request, token: str):
    safe_token = html.escape(token, quote=True)
    return templates.TemplateResponse(request, "password_setup.html", {"token": safe_token})

@router.post("/api/set-password")
async def set_password(payload: config.SetPasswordRequest):
    token_record = database.get_setup_token(payload.token)
    if not token_record:
        raise HTTPException(status_code=400, detail="Invalid or already used setup token.")

    if time.time() > token_record["expires_at"]:
        database.delete_setup_token(payload.token)
        raise HTTPException(status_code=400, detail="Token has expired. Please contact admin for a new link.")

    hashed_pw = auth.hash_password(payload.new_password)
    database.update_user_password(token_record["username"], hashed_pw)
    database.delete_setup_token(payload.token)
    return {"status": "success", "message": "Password set successfully. You can now login to Nexora."}


@router.post("/api/forgot-password")
@limiter.limit("3/minute")
def forgot_password(payload: config.ForgotPasswordRequest, request: Request):
    support_email = os.environ.get("IT_SUPPORT_EMAIL", "itsupport@nexora.com")
    user = database.get_user_by_email(payload.email)
    if not user:
        raise HTTPException(
            status_code=404,
            detail=f"Can't find the user with this email. Please contact the IT team at {support_email}"
        )

    reset_token = secrets.token_urlsafe(32)
    expires_at = time.time() + (15 * 60)
    database.save_setup_token(reset_token, user["username"], expires_at)

    BASE_URL = os.environ.get("APP_BASE_URL", "http://localhost:8000")
    reset_link = f"{BASE_URL}/set-password?token={reset_token}"

    print(f"\n[DEV MODE] PASSWORD RESET LINK FOR {user['username']}:")
    print(f"{reset_link}\n")

    email_sent, email_error = mailer.send_password_reset_email(user["email"], user["username"], reset_link)
    if not email_sent:
        raise HTTPException(
            status_code=500,
            detail=f"Failed to send reset email ({email_error}). Please contact IT team at {support_email}"
        )

    return {
        "status": "success",
        "message": "Password reset link has been sent to your email! Please check your inbox."
    }


@router.post("/api/change-password")
@limiter.limit("5/minute")
def change_password(
    payload: config.ChangePasswordRequest,
    request: Request,
    response: Response,
    current_user: str = Depends(auth.get_current_user)
):
    user = database.get_user(current_user)
    if not auth.verify_password(payload.old_password, user["hashed_password"]):
        raise HTTPException(status_code=400, detail="Current password is incorrect")
    if payload.new_password != payload.confirm_password:
        raise HTTPException(status_code=400, detail="New passwords do not match")
    if payload.new_password == payload.old_password:
        raise HTTPException(status_code=400, detail="New password must be different")

    database.update_user_password(current_user, auth.hash_password(payload.new_password))
    response.delete_cookie(auth.COOKIE_NAME)
    return {"status": "success", "message": "Password changed. Please login again."}


@router.get("/api/my-usage")
async def get_my_usage(current_user: str = Depends(auth.get_current_user)):
    return {
        "status": "success",
        "daily_quota": config.DAILY_AI_LIMIT,
        "used_today": database.count_ai_usage_today(current_user),
        "total_datasets": len(database.get_user_uploads(current_user)),
        "saved_insights": database.count_user_insights(current_user)
    }


@router.get("/api/my-usage/trend")
def get_usage_trend(
    period: str = Query("month"),
    offset: int = Query(0, le=0),
    current_user: str = Depends(auth.get_current_user)
):
    if period not in {"week", "month", "year"}:
        raise HTTPException(status_code=400, detail="Invalid period.")
    labels, data, period_label = database.get_usage_trend(current_user, period, offset)
    return {"labels": labels, "data": data, "period_label": period_label}


@router.get("/api/my-usage/activity")
def get_usage_activity(limit: int = Query(50, ge=1, le=200), current_user: str = Depends(auth.get_current_user)):
    rows = database.get_usage_activity(current_user, limit)
    for r in rows:
        r["timestamp"] = r["timestamp"].replace(" ", "T") + "Z"
    return {"activity": rows}


@router.get("/api/notifications")
def fetch_notifications(current_user: str = Depends(auth.get_current_user)):
    return {"status": "success", **database.get_user_notifications(current_user)}


@router.post("/api/notifications/mark-read")
def read_notifications(current_user: str = Depends(auth.get_current_user)):
    database.mark_notifications_read(current_user)
    return {"status": "success"}
import sqlite3
import time
import datetime
import hashlib
import config
from contextlib import contextmanager
from zoneinfo import ZoneInfo
import calendar
import json

APP_TZ = ZoneInfo("Asia/Kolkata")
DB_PATH = "app_data.db"

# ==========================================
# 1. DATABASE CONNECTION & INIT
# ==========================================

@contextmanager
def get_conn():
    conn = sqlite3.connect(DB_PATH, timeout=10.0) 
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA foreign_keys = ON;")
        conn.execute("PRAGMA journal_mode = WAL;")
        yield conn
        conn.commit()
    finally:
        conn.close()

def init_db():
    with get_conn() as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS users (
                username TEXT PRIMARY KEY,
                hashed_password TEXT NOT NULL
            )""")
            
        conn.execute("""
            CREATE TABLE IF NOT EXISTS uploads (
                upload_id TEXT PRIMARY KEY,
                owner_username TEXT NOT NULL,
                created_at REAL NOT NULL
            )""")
            
        conn.execute("""
            CREATE TABLE IF NOT EXISTS saved_insights (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                upload_id TEXT NOT NULL,
                chart_type TEXT,
                note TEXT,
                created_at REAL NOT NULL
            )""")
            
        conn.execute("""
            CREATE TABLE IF NOT EXISTS password_setup_tokens (
                token TEXT PRIMARY KEY,
                username TEXT NOT NULL,
                expires_at REAL NOT NULL
            )""")
            
        conn.execute("""
            CREATE TABLE IF NOT EXISTS ai_cache (
                upload_id TEXT,
                feature_type TEXT,
                response_json TEXT,
                created_at REAL NOT NULL,
                PRIMARY KEY (upload_id, feature_type)
            )""")
            
        conn.execute("""
            CREATE TABLE IF NOT EXISTS wrangling_pipelines (
                upload_id TEXT PRIMARY KEY,
                steps_json TEXT NOT NULL,
                updated_at REAL NOT NULL
            )""")
        
        conn.execute("""
            CREATE TABLE IF NOT EXISTS ai_usage_logs (
                log_id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL,
                feature_used TEXT NOT NULL,
                tokens_burned INTEGER DEFAULT 0,
                cost_incurred REAL DEFAULT 0.0,
                timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (username) REFERENCES users(username) ON DELETE CASCADE
            )""")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_ai_usage_user_time ON ai_usage_logs(username, timestamp)")

        conn.execute("""
            CREATE TABLE IF NOT EXISTS notifications (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL,
                title TEXT NOT NULL,
                message TEXT NOT NULL,
                link_view TEXT DEFAULT '',
                is_read INTEGER DEFAULT 0,
                created_at REAL NOT NULL,
                FOREIGN KEY (username) REFERENCES users(username) ON DELETE CASCADE
            )""")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(username, id DESC)")
        
        # Alter Tables (Adding Missing Columns)
        cols_log = {row["name"] for row in conn.execute("PRAGMA table_info(ai_usage_logs)").fetchall()}
        if "upload_id" not in cols_log:
            conn.execute("ALTER TABLE ai_usage_logs ADD COLUMN upload_id TEXT")
        if "status" not in cols_log:
            conn.execute("ALTER TABLE ai_usage_logs ADD COLUMN status TEXT DEFAULT 'pending'")
            
        cols_up = {row["name"] for row in conn.execute("PRAGMA table_info(uploads)").fetchall()}
        if "filename" not in cols_up:
            conn.execute("ALTER TABLE uploads ADD COLUMN filename TEXT DEFAULT 'unknown.csv'")
        if "size_bytes" not in cols_up:
            conn.execute("ALTER TABLE uploads ADD COLUMN size_bytes INTEGER DEFAULT 0")
        if "source_upload_id" not in cols_up:
            conn.execute("ALTER TABLE uploads ADD COLUMN source_upload_id TEXT")
        if "shared_by" not in cols_up:
            conn.execute("ALTER TABLE uploads ADD COLUMN shared_by TEXT")
        if "processed_at" not in cols_up:
            conn.execute("ALTER TABLE uploads ADD COLUMN processed_at REAL")
            
        cols = {row["name"] for row in conn.execute("PRAGMA table_info(users)").fetchall()}
        if "email" not in cols:
            conn.execute("ALTER TABLE users ADD COLUMN email TEXT")
            conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users(email)")
        if "role" not in cols:
            conn.execute("ALTER TABLE users ADD COLUMN role TEXT DEFAULT 'analyst'")
        if "ai_enabled" not in cols:
            conn.execute("ALTER TABLE users ADD COLUMN ai_enabled INTEGER DEFAULT 1")
            
        # Smart DRY Loop: Sirf wahi 18 profile columns add honge jo config.PROFILE_COLUMNS me hain!
        for col_name in config.PROFILE_COLUMNS:
            if col_name not in cols:
                conn.execute(f"ALTER TABLE users ADD COLUMN {col_name} TEXT")
        
    purge_expired_tokens() # Yahan call karna zaroori tha!

# ==========================================
# 2. PASSWORD SETUP TOKENS
# ==========================================

def _h(t: str) -> str: 
    return hashlib.sha256(t.encode()).hexdigest()

def save_setup_token(token: str, username: str, expires_at: float):
    with get_conn() as conn:
        conn.execute("DELETE FROM password_setup_tokens WHERE username=?", (username,))
        conn.execute(
            "INSERT INTO password_setup_tokens (token, username, expires_at) VALUES (?, ?, ?)",
            (_h(token), username, expires_at),
        )

def get_setup_token(token: str):
    with get_conn() as conn:
        row = conn.execute(
            "SELECT * FROM password_setup_tokens WHERE token = ?", (_h(token),)
        ).fetchone()
        return dict(row) if row else None

def delete_setup_token(token: str):
    with get_conn() as conn:
        conn.execute("DELETE FROM password_setup_tokens WHERE token = ?", (_h(token),))

def purge_expired_tokens():
    with get_conn() as conn:
        conn.execute("DELETE FROM password_setup_tokens WHERE expires_at < ?", (time.time(),))

# ==========================================
# 3. USERS MANAGEMENT
# ==========================================

def update_user_password(username: str, hashed_password: str):
    with get_conn() as conn:
        conn.execute(
            "UPDATE users SET hashed_password = ? WHERE username = ?",
            (hashed_password, username),
        )

def create_user(username: str, hashed_password: str, email: str, role: str = "analyst"):
    with get_conn() as conn:
        conn.execute(
            "INSERT INTO users (username, hashed_password, email, role) VALUES (?, ?, ?, ?)",
            (username, hashed_password, email, role),
        )

def get_user(username: str):
    with get_conn() as conn:
        row = conn.execute(
            "SELECT * FROM users WHERE username = ?", (username,)
        ).fetchone()
        return dict(row) if row else None

def _purge_upload_metadata(conn, upload_ids: list):
    if not upload_ids:
        return
    ph = ",".join("?" * len(upload_ids))
    conn.execute(f"DELETE FROM saved_insights WHERE upload_id IN ({ph})", upload_ids)
    conn.execute(f"DELETE FROM ai_cache WHERE upload_id IN ({ph})", upload_ids)
    conn.execute(f"DELETE FROM wrangling_pipelines WHERE upload_id IN ({ph})", upload_ids)

def delete_user(username: str):
    with get_conn() as conn:
        upload_ids = [row["upload_id"] for row in conn.execute(
            "SELECT upload_id FROM uploads WHERE owner_username = ?", (username,)
        ).fetchall()]
        conn.execute("DELETE FROM uploads WHERE owner_username = ?", (username,))
        _purge_upload_metadata(conn, upload_ids)
        conn.execute("DELETE FROM users WHERE username = ?", (username,))
        conn.execute("DELETE FROM password_setup_tokens WHERE username = ?", (username,)) 
    return upload_ids

# ==========================================
# 4. PROFILE MANAGEMENT
# ==========================================

def update_user_profile(username: str, fields: dict):
    cols = [c for c in fields if c in config.PROFILE_COLUMNS] 
    if not cols:
        return
    sets = ", ".join(f"{c} = ?" for c in cols)
    with get_conn() as conn:
        conn.execute(f"UPDATE users SET {sets} WHERE username = ?", [fields[c] for c in cols] + [username])

# ==========================================
# 5. UPLOADS & STORAGE
# ==========================================

def get_unique_filename(owner_username: str, filename: str) -> str:
    import os
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT filename FROM uploads WHERE owner_username = ?",
            (owner_username,)
        ).fetchall()
    existing = {r["filename"].lower() for r in rows if r["filename"]}
    if filename.lower() not in existing:
        return filename

    stem, ext = os.path.splitext(filename)
    counter = 1
    while True:
        suffix = f"({counter}){ext}"
        candidate = f"{stem[:120 - len(suffix)]}{suffix}"
        if candidate.lower() not in existing:
            return candidate
        counter += 1

def save_upload_owner(upload_id: str, owner_username: str, filename: str, size_bytes: int = 0):
    with get_conn() as conn:
        conn.execute(
            "INSERT INTO uploads (upload_id, owner_username, filename, size_bytes, created_at) VALUES (?, ?, ?, ?, ?)",
            (upload_id, owner_username, filename, size_bytes, time.time()),
        )

def get_upload_meta(upload_id: str):
    with get_conn() as conn:
        row = conn.execute(
            "SELECT * FROM uploads WHERE upload_id = ?", (upload_id,)
        ).fetchone()
        return dict(row) if row else None

# def get_upload_owner(upload_id: str):
#     meta = get_upload_meta(upload_id)
#     return meta["owner_username"] if meta else None

def get_user_uploads(username: str):
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT upload_id, filename, created_at, COALESCE(processed_at, created_at) AS processed_at, source_upload_id, shared_by FROM uploads WHERE owner_username = ? ORDER BY created_at DESC",
            (username,)
        ).fetchall()
        return [dict(row) for row in rows]

def set_upload_processed_at(upload_id: str, ts: float = None):
    with get_conn() as conn:
        conn.execute("UPDATE uploads SET processed_at = ? WHERE upload_id = ?", (ts or time.time(), upload_id))

def rename_upload(upload_id: str, new_name: str):
    with get_conn() as conn:
        conn.execute("UPDATE uploads SET filename = ? WHERE upload_id = ?", (new_name, upload_id))

def set_upload_size(upload_id: str, size_bytes: int):
    with get_conn() as conn:
        conn.execute("UPDATE uploads SET size_bytes=? WHERE upload_id=?", (size_bytes, upload_id))

def get_user_storage_bytes(username: str) -> int:
    with get_conn() as conn:
        row = conn.execute("SELECT SUM(size_bytes) as total FROM uploads WHERE owner_username = ?", (username,)).fetchone()
        return row["total"] if row and row["total"] else 0

def delete_upload_record(upload_id: str):
    with get_conn() as conn:
        child_ids = [r["upload_id"] for r in conn.execute(
            "SELECT upload_id FROM uploads WHERE source_upload_id = ?", (upload_id,)
        ).fetchall()]
        all_ids = [upload_id] + child_ids
        ph = ",".join("?" * len(all_ids))
        conn.execute(f"DELETE FROM uploads WHERE upload_id IN ({ph})", all_ids)
        _purge_upload_metadata(conn, all_ids)
    return child_ids

def create_shared_upload(
    new_upload_id: str,
    source_upload_id: str,
    sender_username: str,
    recipient_username: str,
    shared_filename: str,
    include_profiler: bool = True,
    include_workspace: bool = True,
    include_orion: bool = True
):
    now = time.time()
    with get_conn() as conn:
        existing = conn.execute(
            "SELECT upload_id FROM uploads WHERE source_upload_id = ? AND owner_username = ?",
            (source_upload_id, recipient_username)
        ).fetchone()
        if existing:
            return None

        conn.execute(
            """INSERT INTO uploads (upload_id, owner_username, filename, size_bytes, created_at, source_upload_id, shared_by)
               VALUES (?, ?, ?, 0, ?, ?, ?)""",
            (new_upload_id, recipient_username, shared_filename, now, source_upload_id, sender_username)
        )

        # Copy selected saved sessions from ai_cache
        allowed_types = []
        if include_profiler:
            allowed_types.extend(["profiler_cache", "executive_summary"])
        if include_workspace:
            allowed_types.append("workspace_layout")
        if include_orion:
            allowed_types.append("orion_session")

        if allowed_types:
            ph = ",".join("?" * len(allowed_types))
            cached_rows = conn.execute(
                f"SELECT feature_type, response_json FROM ai_cache WHERE upload_id = ? AND feature_type IN ({ph})",
                [source_upload_id] + allowed_types
            ).fetchall()
            for r in cached_rows:
                conn.execute(
                    "INSERT INTO ai_cache (upload_id, feature_type, response_json, created_at) VALUES (?, ?, ?, ?)",
                    (new_upload_id, r["feature_type"], r["response_json"], now)
                )

        # Copy saved Bulb insights if profiler or workspace is included
        if include_profiler or include_workspace:
            insights = conn.execute(
                "SELECT chart_type, note, created_at FROM saved_insights WHERE upload_id = ?",
                (source_upload_id,)
            ).fetchall()
            for ins in insights:
                conn.execute(
                    "INSERT INTO saved_insights (upload_id, chart_type, note, created_at) VALUES (?, ?, ?, ?)",
                    (new_upload_id, ins["chart_type"], ins["note"], ins["created_at"])
                )
    return new_upload_id

def get_outgoing_shares(owner_username: str):
    with get_conn() as conn:
        rows = conn.execute("""
            SELECT 
                s.upload_id AS shared_upload_id,
                s.source_upload_id,
                s.filename AS shared_filename,
                orig.filename AS original_filename,
                s.owner_username AS recipient_username,
                s.created_at AS shared_at,
                u.first_name, u.last_name, u.email
            FROM uploads s
            LEFT JOIN uploads orig ON orig.upload_id = s.source_upload_id
            LEFT JOIN users u ON u.username = s.owner_username
            WHERE s.shared_by = ?
            ORDER BY s.created_at DESC
        """, (owner_username,)).fetchall()
        return [dict(r) for r in rows]

def revoke_shared_upload(shared_upload_id: str, owner_username: str) -> bool:
    with get_conn() as conn:
        row = conn.execute(
            "SELECT upload_id FROM uploads WHERE upload_id = ? AND shared_by = ?",
            (shared_upload_id, owner_username)
        ).fetchone()
        if not row:
            return False
        conn.execute("DELETE FROM uploads WHERE upload_id = ?", (shared_upload_id,))
        _purge_upload_metadata(conn, [shared_upload_id])
        return True

def discard_session_data(upload_id: str, feature: str = "profiler"):
    """Har feature (Profiler, Workspace, Processing, SentimentIQ) ko 100% independent rakhta hai.
    Jis feature ka discard dabega, sirf ussi ka data/draft clear hoga."""
    with get_conn() as conn:
        if feature == "profiler":
            conn.execute("DELETE FROM saved_insights WHERE upload_id = ?", (upload_id,))
            # FIX: executive_summary (Orion AI story) ko mat udao taaki user ka AI quota waste na ho
            conn.execute(
                "DELETE FROM ai_cache WHERE upload_id = ? AND feature_type = 'profiler_cache'",
                (upload_id,)
            )
        elif feature == "workspace":
            conn.execute(
                "DELETE FROM ai_cache WHERE upload_id = ? AND feature_type = 'workspace_layout'",
                (upload_id,)
            )
        elif feature == "orion":
            conn.execute(
                "DELETE FROM ai_cache WHERE upload_id = ? AND feature_type = 'orion_session'",
                (upload_id,)
            )
        elif feature == "sentiment":
            conn.execute(
                "DELETE FROM ai_cache WHERE upload_id = ? AND feature_type LIKE 'sentiment\\_%' ESCAPE '\\'",
                (upload_id,)
            )
        elif feature == "all":
            # Emergency / Full reset (except raw parquet file)
            conn.execute("DELETE FROM saved_insights WHERE upload_id = ?", (upload_id,))
            conn.execute("DELETE FROM ai_cache WHERE upload_id = ?", (upload_id,))
            conn.execute("DELETE FROM wrangling_pipelines WHERE upload_id = ?", (upload_id,))
        
# ==========================================
# 6. SAVED INSIGHTS
# ==========================================

def save_insight(upload_id: str, chart_type: str, note: str):
    with get_conn() as conn:
        conn.execute(
            "INSERT INTO saved_insights (upload_id, chart_type, note, created_at) VALUES (?, ?, ?, ?)",
            (upload_id, chart_type, note, time.time()),)
    
def get_insights(upload_id: str):
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT chart_type, note, created_at FROM saved_insights WHERE upload_id = ? ORDER BY created_at ASC",
            (upload_id,),).fetchall()
        return [dict(row) for row in rows]

def get_all_user_insights(username: str):
    """Joins insights with uploads to get filenames for the Global Insights view."""
    with get_conn() as conn:
        rows = conn.execute("""
            SELECT i.id, i.upload_id, i.chart_type, i.note, i.created_at, u.filename 
            FROM saved_insights i
            JOIN uploads u ON i.upload_id = u.upload_id
            WHERE u.owner_username = ?
            ORDER BY i.created_at DESC
        """, (username,)).fetchall()
        return [dict(r) for r in rows]

def _verify_insight_owner(conn, insight_id: int, username: str) -> bool:
    row = conn.execute("""
        SELECT i.id FROM saved_insights i
        JOIN uploads u ON i.upload_id = u.upload_id
        WHERE i.id = ? AND u.owner_username = ?
    """, (insight_id, username)).fetchone()
    return bool(row)

def update_insight(insight_id: int, username: str, note: str) -> bool:
    with get_conn() as conn:
        if not _verify_insight_owner(conn, insight_id, username):
            return False
        conn.execute(
            "UPDATE saved_insights SET note = ?, created_at = ? WHERE id = ?",
            (note, time.time(), insight_id)
        )
        return True

def delete_insight(insight_id: int, username: str) -> bool:
    with get_conn() as conn:
        if not _verify_insight_owner(conn, insight_id, username):
            return False
        conn.execute("DELETE FROM saved_insights WHERE id = ?", (insight_id,))
        return True

# ==========================================
# 7. AI CACHE & WRANGLING PIPELINES
# ==========================================

def save_ai_cache(upload_id: str, feature_type: str, response_json: str):
    with get_conn() as conn:
        conn.execute("""
            INSERT OR REPLACE INTO ai_cache (upload_id, feature_type, response_json, created_at) 
            VALUES (?, ?, ?, ?)
        """, (upload_id, feature_type, response_json, time.time()))

def get_ai_cache(upload_id: str, feature_type: str):
    with get_conn() as conn:
        row = conn.execute(
            "SELECT response_json FROM ai_cache WHERE upload_id = ? AND feature_type = ?", 
            (upload_id, feature_type)
        ).fetchone()
        return row["response_json"] if row else None

def clear_ai_cache_for_upload(upload_id: str):
    """Data Processing apply: stale NON-sentiment caches (profiler_cache, orion_session, ...) hatata hai.
    workspace_layout aur saare sentiment_* entries yahan SAFE rehte hain: SentimentIQ unhe content-hash
    se khud validate karta hai (main.py), aur dropped columns ka sentiment data apply ke baad prune hota hai."""
    with get_conn() as conn:
        conn.execute(
            "DELETE FROM ai_cache WHERE upload_id = ? AND feature_type != 'workspace_layout' "
            "AND feature_type NOT LIKE 'sentiment\\_%' ESCAPE '\\'",
            (upload_id,)
        )

def list_ai_cache_keys(upload_id: str, prefix: str):
    with get_conn() as conn:
        rows = conn.execute("SELECT feature_type FROM ai_cache WHERE upload_id = ?", (upload_id,)).fetchall()
    return [r["feature_type"] for r in rows if r["feature_type"].startswith(prefix)]

def delete_ai_cache(upload_id: str, feature_type: str):
    with get_conn() as conn:
        conn.execute("DELETE FROM ai_cache WHERE upload_id = ? AND feature_type = ?", (upload_id, feature_type))

def save_wrangling_pipeline(upload_id: str, steps_json: str):
    with get_conn() as conn:
        conn.execute("""
            INSERT OR REPLACE INTO wrangling_pipelines (upload_id, steps_json, updated_at) 
            VALUES (?, ?, ?)
        """, (upload_id, steps_json, time.time()))

def get_wrangling_pipeline(upload_id: str):
    with get_conn() as conn:
        row = conn.execute("SELECT steps_json FROM wrangling_pipelines WHERE upload_id = ?", (upload_id,)).fetchone()
        return row["steps_json"] if row else "[]"

# ==========================================
# 8. AI USAGE LOGS & QUOTA
# ==========================================

def toggle_user_ai(username: str, enable: bool):
    with get_conn() as conn:
        val = 1 if enable else 0
        conn.execute("UPDATE users SET ai_enabled = ? WHERE username = ?", (val, username))

def day_start_utc_str() -> str:
    now = datetime.datetime.now(APP_TZ)
    start = now.replace(hour=0, minute=0, second=0, microsecond=0)
    return start.astimezone(datetime.timezone.utc).strftime("%Y-%m-%d %H:%M:%S")

def _expire_stale(conn, minutes: int = 10):
    """10 minute se zyada purane 'pending' ko 'failed' mark karo (crash ke baad ki safai)."""
    conn.execute(
        "UPDATE ai_usage_logs SET status='failed' "
        "WHERE status='pending' AND timestamp < datetime('now', ?)",
        (f"-{minutes} minutes",))

def _used_today(conn, username: str) -> int:
    # COALESCE: purani rows jinka status NULL ho, wo bhi sahi count hon
    return conn.execute(
        "SELECT COUNT(*) FROM ai_usage_logs "
        "WHERE username=? AND timestamp>=? AND COALESCE(status,'pending')!='failed'",
        (username, day_start_utc_str())).fetchone()[0]

def consume_ai_quota(username: str, feature: str, upload_id: str = None, limit: int = 50):
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        _expire_stale(conn)  # <-- NAYI LINE: Same connection pass kar rahe hain (No Deadlock)
        u = conn.execute("SELECT ai_enabled FROM users WHERE username=?", (username,)).fetchone()
        if not u or not u["ai_enabled"]:
            return None
            
        if _used_today(conn, username) >= limit: # <-- NAYI LINE: Helper function
            return None
            
        cur = conn.execute(
            "INSERT INTO ai_usage_logs (username, feature_used, upload_id) VALUES (?,?,?)",
            (username, feature, upload_id))
        return cur.lastrowid

def finish_ai_usage(log_id: int, status: str):
    with get_conn() as conn:
        conn.execute("UPDATE ai_usage_logs SET status=? WHERE log_id=?", (status, log_id))

def count_ai_usage_today(username: str) -> int:
    with get_conn() as conn:
        return _used_today(conn, username) # <-- Duplicate SQL khatam
    
def count_user_insights(username: str) -> int:
    with get_conn() as conn:
        return conn.execute("""
            SELECT COUNT(*) FROM saved_insights si
            JOIN uploads u ON u.upload_id = si.upload_id
            WHERE u.owner_username = ?""", (username,)).fetchone()[0]
        
def get_usage_trend(username: str, period: str = "month", offset: int = 0):
    now = datetime.datetime.now(APP_TZ)
    today = now.date()
    offset_min = int(now.utcoffset().total_seconds() // 60)

    def _to_utc_str(d: datetime.date) -> str:
        return (datetime.datetime.combine(d, datetime.time.min, tzinfo=APP_TZ)
                .astimezone(datetime.timezone.utc).strftime("%Y-%m-%d %H:%M:%S"))

    if period == "week":
        monday = today - datetime.timedelta(days=today.weekday()) + datetime.timedelta(weeks=offset)
        sunday = monday + datetime.timedelta(days=6)
        start_d, end_d = monday, sunday + datetime.timedelta(days=1)
        period_label = f"{monday.strftime('%d %b')} – {sunday.strftime('%d %b %Y')}"
        group_expr = "date(timestamp, ?)"
    elif period == "year":
        target_year = today.year + offset
        start_d = datetime.date(target_year, 1, 1)
        end_d = datetime.date(target_year + 1, 1, 1)
        period_label = f"Year {target_year}"
        group_expr = "strftime('%Y-%m', timestamp, ?)"
    else:
        total_months = (today.year * 12 + (today.month - 1)) + offset
        target_year, target_month = divmod(total_months, 12)
        target_month += 1
        _, num_days = calendar.monthrange(target_year, target_month)
        start_d = datetime.date(target_year, target_month, 1)
        end_d = datetime.date(target_year + (1 if target_month == 12 else 0), 1 if target_month == 12 else target_month + 1, 1)
        period_label = f"{calendar.month_name[target_month]} {target_year}"
        group_expr = "date(timestamp, ?)"

    with get_conn() as conn:
        rows = conn.execute(
            f"""SELECT {group_expr} AS bucket, COUNT(*) AS c
                FROM ai_usage_logs
                WHERE username=? AND COALESCE(status,'pending')!='failed'
                AND timestamp >= ? AND timestamp < ?
                GROUP BY bucket""",
            (f"{offset_min:+d} minutes", username, _to_utc_str(start_d), _to_utc_str(end_d))
        ).fetchall()

    counts = {r["bucket"]: r["c"] for r in rows}
    labels, data = [], []

    if period == "week":
        for i in range(7):
            d = start_d + datetime.timedelta(days=i)
            labels.append(d.strftime("%a %d %b"))
            data.append(counts.get(d.isoformat(), 0))
    elif period == "year":
        for m in range(1, 13):
            key = f"{start_d.year}-{m:02d}"
            labels.append(calendar.month_abbr[m])
            data.append(counts.get(key, 0))
    else:
        m_abbr = calendar.month_abbr[start_d.month]
        for day in range(1, num_days + 1):
            d_str = datetime.date(start_d.year, start_d.month, day).isoformat()
            labels.append(f"{day} {m_abbr}")
            data.append(counts.get(d_str, 0))

    return labels, data, period_label

def get_usage_activity(username: str, limit: int = 50):
    with get_conn() as conn:
        rows = conn.execute("""
            SELECT l.timestamp, l.feature_used, l.status, u.filename
            FROM ai_usage_logs l
            LEFT JOIN uploads u ON u.upload_id = l.upload_id
            WHERE l.username = ?
            ORDER BY l.log_id DESC LIMIT ?""", (username, limit)).fetchall()
    return [dict(r) for r in rows]

def get_user_by_email(email: str):
    with get_conn() as conn:
        row = conn.execute(
            "SELECT * FROM users WHERE LOWER(TRIM(email)) = LOWER(?)", (email.strip(),)).fetchone()
        return dict(row) if row else None

def get_all_analysts_overview():
    """Fetches all analysts with their full profile, today's AI usage, and storage stats in ONE query."""
    start_utc = day_start_utc_str()
    with get_conn() as conn:
        rows = conn.execute("""
            SELECT 
                u.username, u.email, u.role, u.ai_enabled,
                u.first_name, u.last_name, u.phone, u.employee_id,
                u.designation, u.department, u.team, u.manager_name,
                u.employment_type, u.date_of_joining, u.work_location,
                u.address, u.city_state, u.pin_code, u.country,
                u.skills, u.experience_years, u.education, u.college_university,
                COALESCE((
                    SELECT COUNT(*) FROM ai_usage_logs l 
                    WHERE l.username = u.username 
                      AND l.timestamp >= ? 
                      AND COALESCE(l.status, 'pending') != 'failed'
                ), 0) AS used_today,
                COALESCE((
                    SELECT COUNT(*) FROM uploads up WHERE up.owner_username = u.username
                ), 0) AS total_files,
                COALESCE((
                    SELECT SUM(up.size_bytes) FROM uploads up WHERE up.owner_username = u.username
                ), 0) AS total_bytes
            FROM users u
            WHERE u.role != 'admin'
            ORDER BY u.username ASC
        """, (start_utc,)).fetchall()
        return [dict(r) for r in rows]
    
def get_admin_usage_analytics(start_utc: str = None, end_utc: str = None, employee: str = None):
    """Pillar 3: Dynamic Usage Monitoring & Export data."""
    with get_conn() as conn:
        where_clauses = ["u.role != 'admin'"]
        params = []
        if employee and employee != "all":
            where_clauses.append("u.username = ?")
            params.append(employee)

        log_conds = ["l.username = u.username"]
        if start_utc:
            log_conds.append("l.timestamp >= ?")
            params.append(start_utc)
        if end_utc:
            log_conds.append("l.timestamp < ?")
            params.append(end_utc)
        log_where = " AND ".join(log_conds)

        # Fetch all matching logs for aggregation & export
        query = f"""
            SELECT 
                u.username, u.first_name, u.last_name, u.department, u.designation,
                l.log_id, l.feature_used, l.status, l.timestamp, up.filename
            FROM users u
            LEFT JOIN ai_usage_logs l ON ({log_where})
            LEFT JOIN uploads up ON up.upload_id = l.upload_id
            WHERE {" AND ".join(where_clauses)}
            ORDER BY l.timestamp DESC
        """
        rows = conn.execute(query, params).fetchall()

    emp_map = {}
    raw_logs = []
    for r in rows:
        uname = r["username"]
        if uname not in emp_map:
            full_name = " ".join(filter(None, [r["first_name"], r["last_name"]])) or uname
            emp_map[uname] = {
                "username": uname,
                "full_name": full_name,
                "department": r["department"] or "Unassigned",
                "total_queries": 0,
                "successful": 0,
                "failed": 0,
                "orion_story": 0,
                "orion_nl_query": 0,
                "sentiment_iq": 0,
                "last_active": None,
                "daily_breakdown": {}
            }
        if r["log_id"] is not None:
            st = r["status"] or "ok"
            feat = r["feature_used"]
            ts = r["timestamp"]
            day_key = ts[:10] if ts else "Unknown"

            if st != "failed":
                emp_map[uname]["total_queries"] += 1
                emp_map[uname]["successful"] += 1
                if feat in emp_map[uname]:
                    emp_map[uname][feat] += 1
                emp_map[uname]["daily_breakdown"][day_key] = emp_map[uname]["daily_breakdown"].get(day_key, 0) + 1
            else:
                emp_map[uname]["failed"] += 1

            if not emp_map[uname]["last_active"] or ts > emp_map[uname]["last_active"]:
                emp_map[uname]["last_active"] = ts

            raw_logs.append({
                "username": uname,
                "full_name": emp_map[uname]["full_name"],
                "department": emp_map[uname]["department"],
                "feature_used": feat,
                "dataset": r["filename"] or "(deleted)",
                "status": st,
                "timestamp": ts
            })

    summary_list = sorted(emp_map.values(), key=lambda x: x["total_queries"], reverse=True)
    return {"summary": summary_list, "logs": raw_logs}


def get_admin_storage_governance(stale_days: int = 30):
    """Pillar 4: Storage Governance - Employee contribution, file counts, and stale files."""
    now = time.time()
    stale_cutoff = now - (stale_days * 86400)

    with get_conn() as conn:
        uploads = [dict(r) for r in conn.execute("""
            SELECT up.upload_id, up.filename, up.owner_username, up.size_bytes, up.created_at,
                   u.first_name, u.last_name, u.department
            FROM uploads up
            LEFT JOIN users u ON u.username = up.owner_username
            ORDER BY up.size_bytes DESC
        """).fetchall()]

    total_bytes = sum(u["size_bytes"] or 0 for u in uploads)
    stale_files = []
    emp_storage = {}

    for u in uploads:
        sz = u["size_bytes"] or 0
        age_days = max(0, int((now - u["created_at"]) // 86400))
        u["age_days"] = age_days
        u["size_mb"] = round(sz / (1024 * 1024), 2)
        u["is_stale"] = u["created_at"] < stale_cutoff

        if u["is_stale"]:
            stale_files.append(u)

        owner = u["owner_username"]
        if owner not in emp_storage:
            full_name = " ".join(filter(None, [u.get("first_name"), u.get("last_name")])) or owner
            emp_storage[owner] = {
                "username": owner,
                "full_name": full_name,
                "department": u.get("department") or "Unassigned",
                "file_count": 0,
                "total_bytes": 0,
                "stale_count": 0,
                "oldest_days": 0
            }
        emp_storage[owner]["file_count"] += 1
        emp_storage[owner]["total_bytes"] += sz
        if u["is_stale"]:
            emp_storage[owner]["stale_count"] += 1
        if age_days > emp_storage[owner]["oldest_days"]:
            emp_storage[owner]["oldest_days"] = age_days

    emp_list = []
    for emp in emp_storage.values():
        emp["size_mb"] = round(emp["total_bytes"] / (1024 * 1024), 2)
        emp["share_pct"] = round((emp["total_bytes"] / total_bytes) * 100, 1) if total_bytes > 0 else 0.0
        emp_list.append(emp)
    emp_list.sort(key=lambda x: x["total_bytes"], reverse=True)

    return {
        "total_files": len(uploads),
        "total_bytes": total_bytes,
        "total_mb": round(total_bytes / (1024 * 1024), 2),
        "total_gb": round(total_bytes / (1024 ** 3), 3),
        "stale_files_count": len(stale_files),
        "stale_bytes": sum(f["size_bytes"] or 0 for f in stale_files),
        "stale_mb": round(sum(f["size_bytes"] or 0 for f in stale_files) / (1024 * 1024), 2),
        "employees": emp_list,
        "files": uploads
    }
    
# 9. IN-APP NOTIFICATIONS (IMMUTABLE LOG)

def create_notification(username: str, title: str, message: str, link_view: str = ""):
    with get_conn() as conn:
        conn.execute(
            "INSERT INTO notifications (username, title, message, link_view, is_read, created_at) VALUES (?, ?, ?, ?, 0, ?)",
            (username, title, message, link_view, time.time())
        )
        # Keep latest 50 notifications per user so DB stays lightweight
        conn.execute("""
            DELETE FROM notifications
            WHERE username = ? AND id NOT IN (
                SELECT id FROM notifications WHERE username = ? ORDER BY id DESC LIMIT 50
            )
        """, (username, username))

def get_user_notifications(username: str, limit: int = 30):
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT id, title, message, link_view, is_read, created_at FROM notifications WHERE username = ? ORDER BY id DESC LIMIT ?",
            (username, limit)
        ).fetchall()
        unread = conn.execute(
            "SELECT COUNT(*) FROM notifications WHERE username = ? AND is_read = 0",
            (username,)
        ).fetchone()[0]
        return {"items": [dict(r) for r in rows], "unread_count": unread}

def mark_notifications_read(username: str):
    with get_conn() as conn:
        conn.execute("UPDATE notifications SET is_read = 1 WHERE username = ? AND is_read = 0", (username,))

# Section 7 me get_ai_cache ke bilkul neeche:
def get_parsed_cache(upload_id: str, feature_type: str, default=None):
    """Fetches JSON string from ai_cache and returns parsed Python dict/list directly."""
    raw = get_ai_cache(upload_id, feature_type)
    if not raw:
        return default
    try:
        return json.loads(raw)
    except (TypeError, ValueError):
        return raw if raw is not None else default
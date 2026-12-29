import time
import logging
import datetime
import threading
from contextlib import asynccontextmanager
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.gzip import GZipMiddleware
from slowapi.errors import RateLimitExceeded
from utils import limiter
from sentiment_engine import _warmup_umap_numba
from routers import auth as auth_router, admin, datasets, analytics, orion_ai
import database

# Configure Terminal Logging with Date & Time (DD-MM-YYYY HH:MM:SS)
logging.basicConfig(
    level=logging.INFO,
    format="[%(asctime)s] %(levelname)s: %(message)s",
    datefmt="%d-%m-%Y %H:%M:%S",
    force=True,
)

@asynccontextmanager
async def lifespan(app: FastAPI):
    # Pre-compile Numba/UMAP kernels in background on startup so first SentimentIQ click has zero JIT lag
    threading.Thread(target=_warmup_umap_numba, daemon=True).start()
    yield

app = FastAPI(title="Nexora", lifespan=lifespan)

# Middlewares & Static Assets
app.add_middleware(GZipMiddleware, minimum_size=1000)
app.mount("/static", StaticFiles(directory="static"), name="static")

# Rate Limiter Setup
app.state.limiter = limiter
async def _silent_rate_limit_handler(request: Request, exc: RateLimitExceeded):
    return JSONResponse(
        status_code=429,
        content={"detail": "Too many attempts. Please try again later."}
    )

app.add_exception_handler(RateLimitExceeded, _silent_rate_limit_handler)

# Initialize SQLite Database
database.init_db()

@app.middleware("http")
async def security_and_logger_middleware(request: Request, call_next):
    start_t = time.time()
    response = await call_next(request)
    duration_ms = round((time.time() - start_t) * 1000, 1)
    now_ts = datetime.datetime.now(database.APP_TZ).strftime("%d-%m-%Y %H:%M:%S")
    print(f"[{now_ts}] {request.client.host if request.client else 'local'} - \"{request.method} {request.url.path}\" {response.status_code} ({duration_ms}ms)")

    # Security Headers
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; "
        "script-src 'self' https://cdn.jsdelivr.net 'unsafe-inline'; "
        "style-src 'self' 'unsafe-inline'; "
        "img-src 'self' data:"
    )
    return response

# Register Modular API Routers
app.include_router(auth_router.router)
app.include_router(admin.router)
app.include_router(datasets.router)
app.include_router(analytics.router)
app.include_router(orion_ai.router)
import pandas as pd
import numpy as np
from sklearn.preprocessing import StandardScaler, MinMaxScaler, LabelEncoder
import re
import nltk
from nltk.corpus import stopwords
from nltk.stem import WordNetLemmatizer
from pydantic import BaseModel, Field, EmailStr
from typing import List
import os
from dotenv import load_dotenv
from vaderSentiment.vaderSentiment import SentimentIntensityAnalyzer

# =========================================================
# SECTION 1: IMPORTS & LOAD ENV
# =========================================================

load_dotenv()

# =========================================================
# SECTION 2: SYSTEM LIMITS & CONSTANTS
# =========================================================
MAX_FILE_SIZE = int(os.environ.get("MAX_FILE_SIZE_MB", 50)) * 1024 * 1024
ALLOWED_AGG_FUNCS = {"mean", "sum", "count", "median", "min", "max"}
MAX_SCATTER_POINTS = int(os.environ.get("MAX_SCATTER_POINTS", 2000))
MAX_CHART_BUCKETS = int(os.environ.get("MAX_CHART_BUCKETS", 50))
TEMP_DIR = os.environ.get("TEMP_DIR", "temp_data")
TEMP_STORAGE_QUOTA_GB = float(os.environ.get("TEMP_STORAGE_QUOTA_GB", 5))
DAILY_AI_LIMIT = int(os.environ.get("DAILY_AI_LIMIT", 50))

# Profile Validation (Strict RBAC Split)
# 1. Analyst Personal & Professional data edit

ANALYST_EDITABLE = {
    "phone", "address", "city_state", "pin_code", 
    "country", "skills", "experience_years", "education", "college_university"
}

# 2. Admin employee Organizational data edit 
ADMIN_ORG_EDITABLE = {
    "first_name", "last_name", "employee_id", "designation", 
    "department", "team", "manager_name", "employment_type", 
    "date_of_joining", "work_location"
}
# Dono sets ko combine karke database whitelist ban gayi
PROFILE_COLUMNS = ANALYST_EDITABLE | ADMIN_ORG_EDITABLE
PHONE_RE = re.compile(r"^[0-9+\-\s()]{7,20}$")

# =========================================================
# SECTION 3: NLP, MACHINE LEARNING AND AI Models SETUP
# =========================================================

# NLP Models loaded into memory
analyzer = SentimentIntensityAnalyzer()
lemmatizer = WordNetLemmatizer()

try:
    nltk.data.find('corpora/wordnet')
except LookupError:
    nltk.download('wordnet', quiet=True)
    nltk.download('omw-1.4', quiet=True)

try:
    nltk.data.find('corpora/stopwords')
except LookupError:
    nltk.download('stopwords', quiet=True)

STOPWORDS = set(stopwords.words('english'))

def extract_meaningful_words(text: str, apply_lemmatization: bool = False) -> list:
    """Centralized function for NLP word extraction"""
    words = re.findall(r'[a-z]+', str(text).lower())
    if apply_lemmatization:
        return [lemmatizer.lemmatize(w) for w in words if w not in STOPWORDS and len(w) > 2]
    return [w for w in words if w not in STOPWORDS and len(w) > 2]

GROQ_API_KEY = os.getenv("GROQ_API_KEY")
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY")
OPENROUTER_API_KEY = os.getenv("OPENROUTER_API_KEY")
GITHUB_TOKEN = os.getenv("GITHUB_TOKEN")

CALL_TIMEOUT_SECONDS = 15

# Tier 1A: Orion AI Analyst (Low-to-High: Speed & Schema Routing)
GROQ_NL_MODELS = ["openai/gpt-oss-20b", "qwen/qwen3.8-27b"]
OPENROUTER_NL_MODELS = [
    "baidu/ernie-5.5-flash-preview:free",
    "recursive/flint-v1.1:free",
    "nvidia/nemotron-3.5-lightning:free",
    "google/gemma-4-26b-a4b-it:free",
]
GEMINI_FAST_MODELS = [
    "gemini-3-flash-preview",
    "gemini-3.1-flash-lite-preview",
    "gemini-3.5-flash-lite",
    "gemini-3.8-flash",
]

# Tier 1B: SentimentIQ VoC (High-to-Low: Review Comprehension & Naming)
GROQ_VOC_MODELS = ["qwen/qwen3.8-27b", "openai/gpt-oss-20b"]
OPENROUTER_VOC_MODELS = [
    "baidu/ernie-5.5-flash-preview:free",
    "google/gemma-4-31b-it:free",
    "recursive/flint-v1.1:free",
    "google/gemma-4-26b-a4b-it:free",
]

# Tier 2: Data Profiler Executive Summary (Deep Analytical Reasoning)
GEMINI_DEEP_MODELS = [
    "gemini-3-flash-preview",
    "gemini-3.8-flash",
    "gemini-3.7-flash",
    "gemini-3.1-flash-lite-preview",
]
OPENROUTER_DEEP_MODELS = [
    "nvidia/nemotron-3-ultra-550b-a55b:free",
    "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
    "baidu/ernie-5.5-flash-preview:free",
    "google/gemma-4-31b-it:free",
]
GROQ_DEEP_MODELS = ["openai/gpt-oss-120b", "qwen/qwen3.8-27b"]

GITHUB_MODEL = "gpt-4o-mini"
# =========================================================
# SECTION 4: DATA PROCESSING HANDLERS
# =========================================================

def _op_drop_na(df: pd.DataFrame, params: dict) -> pd.DataFrame:
    cols = params.get("columns")
    return df.dropna(subset=cols) if cols else df.dropna()

def _op_fill_value(df: pd.DataFrame, params: dict) -> pd.DataFrame:
    col = params.get("column")
    val = params.get("value")
    if col and val is not None and col in df.columns:
        col_type = df[col].dtype
        if pd.api.types.is_numeric_dtype(col_type) and not isinstance(val, (int, float)):
            raise ValueError(f"Type mismatch: Cannot fill numeric column '{col}' with text/string value.")
        df[col] = df[col].fillna(val)
    return df

def _op_drop_columns(df: pd.DataFrame, params: dict) -> pd.DataFrame:
    cols = params.get("columns", [])
    valid_cols = [c for c in cols if c in df.columns]
    return df.drop(columns=valid_cols)

def _op_drop_duplicates(df: pd.DataFrame, params: dict) -> pd.DataFrame:
    cols = params.get("columns")
    return df.drop_duplicates(subset=cols) if cols else df.drop_duplicates()

def _op_rename_column(df: pd.DataFrame, params: dict) -> pd.DataFrame:
    old_name = params.get("old_name")
    new_name = params.get("new_name")
    if old_name and new_name and old_name in df.columns:
        return df.rename(columns={old_name: new_name})
    return df

def _op_change_dtype(df: pd.DataFrame, params: dict) -> pd.DataFrame:
    col = params.get("column")
    new_type = params.get("type") 
    if col and col in df.columns and new_type:
        try:
            if new_type == 'datetime64':
                df[col] = pd.to_datetime(df[col], errors='coerce')
            else:
                df[col] = df[col].astype(new_type)
        except Exception as e:
            raise ValueError(f"Could not convert column '{col}' to {new_type}. Check data format.")
    return df

def _op_label_encode(df: pd.DataFrame, params: dict) -> pd.DataFrame:
    col = params.get("column")
    if col and col in df.columns:
        le = LabelEncoder()
        clean_mask = df[col].notna()
        codes = pd.Series(pd.NA, index=df.index, dtype="Int64") # Int64 supports NaNs
        codes[clean_mask] = le.fit_transform(df.loc[clean_mask, col].astype(str))
        df[col] = codes
    return df

def _op_one_hot_encode(df: pd.DataFrame, params: dict) -> pd.DataFrame:
    col = params.get("column")
    if col and col in df.columns:
        df = pd.get_dummies(df, columns=[col], drop_first=True)
    return df

def _op_standard_scale(df: pd.DataFrame, params: dict) -> pd.DataFrame:
    cols = params.get("columns", [])
    valid_cols = [c for c in cols if c in df.columns and pd.api.types.is_numeric_dtype(df[c])]
    if valid_cols:
        scaler = StandardScaler()
        df[valid_cols] = scaler.fit_transform(df[valid_cols])
    return df

def _op_min_max_scale(df: pd.DataFrame, params: dict) -> pd.DataFrame:
    cols = params.get("columns", [])
    valid_cols = [c for c in cols if c in df.columns and pd.api.types.is_numeric_dtype(df[c])]
    if valid_cols:
        scaler = MinMaxScaler()
        df[valid_cols] = scaler.fit_transform(df[valid_cols])
    return df

def _op_extract_datetime(df: pd.DataFrame, params: dict) -> pd.DataFrame:
    col = params.get("column")
    part = params.get("part") 
    if col not in df.columns:
        raise ValueError(f"Column '{col}' not found.")
    
    # Auto-fallback to parse text as date if not already datetime
    s = df[col] if pd.api.types.is_datetime64_any_dtype(df[col]) else pd.to_datetime(df[col], errors='coerce', utc=True)
    
    if s.isna().all():
        raise ValueError(f"Column '{col}' does not contain valid dates.")
        
    new_col_name = f"{col}_{part}"
    if part == "year":
        df[new_col_name] = s.dt.year
    elif part == "month":
        df[new_col_name] = s.dt.month
    elif part == "day":
        df[new_col_name] = s.dt.day
    elif part == "weekday":
        df[new_col_name] = s.dt.day_name()
    return df

def _op_advanced_impute(df: pd.DataFrame, params: dict) -> pd.DataFrame:
    col = params.get("column")
    strategy = params.get("strategy") 
    if col in df.columns:
        if strategy == "ffill":
            df[col] = df[col].ffill()
        elif strategy == "bfill":
            df[col] = df[col].bfill()
        elif strategy == "mean" and pd.api.types.is_numeric_dtype(df[col]):
            df[col] = df[col].fillna(df[col].mean())
        elif strategy == "median" and pd.api.types.is_numeric_dtype(df[col]):
            df[col] = df[col].fillna(df[col].median())
        elif strategy == "mode":
            df[col] = df[col].fillna(df[col].mode()[0])
    return df

def _op_cap_outliers(df: pd.DataFrame, params: dict) -> pd.DataFrame:
    col = params.get("column")
    if col in df.columns and pd.api.types.is_numeric_dtype(df[col]):
        q1 = df[col].quantile(0.25)
        q3 = df[col].quantile(0.75)
        iqr = q3 - q1
        lower_bound = q1 - 1.5 * iqr
        upper_bound = q3 + 1.5 * iqr
        df[col] = df[col].clip(lower=lower_bound, upper=upper_bound)
    return df

def _op_binning(df: pd.DataFrame, params: dict) -> pd.DataFrame:
    col = params.get("column")
    bins = params.get("bins") 
    labels = params.get("labels") 
    new_col_name = params.get("new_col_name", f"{col}_binned")
    if col in df.columns and pd.api.types.is_numeric_dtype(df[col]) and bins:
        df[new_col_name] = pd.cut(df[col], bins=bins, labels=labels)
    return df

def _op_math_column(df: pd.DataFrame, params: dict) -> pd.DataFrame:
    col1 = params.get("col1")
    col2 = params.get("col2")
    operator = params.get("operator") 
    new_col = params.get("new_col_name")
    if col1 in df.columns and col2 in df.columns:
        if operator == "add":
            df[new_col] = df[col1] + df[col2]
        elif operator == "sub":
            df[new_col] = df[col1] - df[col2]
        elif operator == "mul":
            df[new_col] = df[col1] * df[col2]
        elif operator == "div":
            df[new_col] = df[col1] / df[col2].replace(0, np.nan) 
    return df

def _op_filter_rows(df: pd.DataFrame, params: dict) -> pd.DataFrame:
    col = params.get("column")
    condition = params.get("condition") 
    value = params.get("value")
    
    if col in df.columns and value is not None:
        if condition == "equals":
            return df[df[col] == value]
        elif condition == "greater_than":
            return df[df[col] > float(value)]
        elif condition == "less_than":
            return df[df[col] < float(value)]
        elif condition == "contains":
            return df[df[col].astype(str).str.contains(str(value), case=False, na=False)]
    return df

def _op_normalize_text(df: pd.DataFrame, params: dict) -> pd.DataFrame:
    col = params.get("column")
    action = params.get("action") 
    
    if col in df.columns: # Removed strict object dtype check so it works safely
        s = df[col].astype("string") # Use pandas string dtype to preserve NaNs
        if action == "lowercase":
            df[col] = s.str.lower()
        elif action == "uppercase":
            df[col] = s.str.upper()
        elif action == "title":
            df[col] = s.str.title()
        elif action == "strip":
            df[col] = s.str.strip()
    return df

def _op_replace_value(df: pd.DataFrame, params: dict) -> pd.DataFrame:
    col = params.get("column")
    target_val = params.get("target_value") 
    new_val = params.get("new_value", np.nan) 
    
    if col in df.columns:
        df[col] = df[col].replace(target_val, new_val)
    return df

def _op_split_column(df: pd.DataFrame, params: dict) -> pd.DataFrame:
    col = params.get("column")
    delimiter = params.get("delimiter", ",")
    
    if col in df.columns:
        split_df = df[col].astype("string").str.split(delimiter, expand=True)
        split_df.columns = [f"{col}_{i+1}" for i in range(split_df.shape[1])]
        df = pd.concat([df, split_df], axis=1)
    return df

def _op_drop_outliers(df: pd.DataFrame, params: dict) -> pd.DataFrame:
    col = params.get("column")
    
    if col in df.columns and pd.api.types.is_numeric_dtype(df[col]):
        q1 = df[col].quantile(0.25)
        q3 = df[col].quantile(0.75)
        iqr = q3 - q1
        lower_bound = q1 - 1.5 * iqr
        upper_bound = q3 + 1.5 * iqr
        df = df[(df[col] >= lower_bound) & (df[col] <= upper_bound)]
    return df

def _op_empty_to_null(df: pd.DataFrame, params: dict) -> pd.DataFrame:
    col = params.get("column")
    if col == "ALL":
        for c in df.select_dtypes(include=["object", "string"]).columns:
            df[c] = df[c].replace(r'^\s*$', np.nan, regex=True)
    elif col in df.columns:
        df[col] = df[col].replace(r'^\s*$', np.nan, regex=True)
    return df

def _op_drop_null_threshold(df: pd.DataFrame, params: dict) -> pd.DataFrame:
    threshold = float(params.get("threshold", 80))
    min_valid = int(((100 - threshold) / 100) * len(df))
    return df.dropna(axis=1, thresh=min_valid)

def _op_clean_text_nlp(df: pd.DataFrame, params: dict) -> pd.DataFrame:
    col = params.get("column")
    if col in df.columns:
        s = df[col].astype("string")
        if params.get("remove_urls"):
            s = s.str.replace(r'https?://\S+|www\.\S+', '', regex=True)
        if params.get("remove_html"):
            s = s.str.replace(r'<.*?>', '', regex=True)
        if params.get("remove_special"):
            s = s.str.replace(r'[^a-zA-Z0-9\s]', ' ', regex=True)
        if params.get("collapse_spaces"):
            s = s.str.replace(r'\s+', ' ', regex=True).str.strip()
        df[col] = s.replace(r'^\s*$', np.nan, regex=True)
    return df

OPERATION_HANDLERS = {
    "drop_na": _op_drop_na,
    "fill_value": _op_fill_value,
    "drop_columns": _op_drop_columns,
    "drop_duplicates": _op_drop_duplicates,
    "rename_column": _op_rename_column,
    "change_dtype": _op_change_dtype,
    "label_encode": _op_label_encode,
    "one_hot_encode": _op_one_hot_encode,
    "standard_scale": _op_standard_scale,
    "min_max_scale": _op_min_max_scale,
    "extract_datetime": _op_extract_datetime,
    "advanced_impute": _op_advanced_impute,
    "cap_outliers": _op_cap_outliers,
    "binning": _op_binning,
    "math_column": _op_math_column,
    "filter_rows": _op_filter_rows,
    "normalize_text": _op_normalize_text,
    "replace_value": _op_replace_value,
    "split_column": _op_split_column,
    "drop_outliers": _op_drop_outliers,
    "empty_to_null": _op_empty_to_null,
    "drop_null_threshold": _op_drop_null_threshold,
    "clean_text_nlp": _op_clean_text_nlp,
}

# =========================================================
# SECTION 5: API REQUEST SCHEMAS (PYDANTIC MODELS)
# =========================================================

class CustomHeatmapRequest(BaseModel):
    upload_id: str
    columns: List[str]
    include_bool: bool = False

class PurgeRequest(BaseModel):
    upload_id: str

class ShareDatasetRequest(BaseModel):
    upload_id: str
    recipient: str = Field(..., min_length=2, max_length=120)
    include_profiler: bool = True
    include_workspace: bool = True
    include_orion: bool = True

class DrillDownRequest(BaseModel):
    upload_id: str
    text_col: str = Field(..., max_length=100)      
    keyword: str = Field(..., max_length=100)       
    target_col: str = Field(..., max_length=100)    

class CreateUserRequest(BaseModel):
    first_name: str = Field(..., max_length=50)
    last_name: str = Field(..., max_length=50)
    email: EmailStr
    
class SetPasswordRequest(BaseModel):
    token: str = Field(...)
    new_password: str = Field(..., min_length=10, max_length=128)

class ToggleAIRequest(BaseModel):
    enable: bool

class InsightRequest(BaseModel):
    upload_id: str
    chart_type: str = Field(..., max_length=100)
    note: str = Field(..., max_length=8000)

class AINLQueryRequest(BaseModel):
    upload_id: str
    query: str = Field(..., max_length=500)

class AISummaryRequest(BaseModel):
    upload_id: str

class SentimentIQRequest(BaseModel):
    upload_id: str
    column: str
    sentiment_type: str = Field(..., description="'positive', 'negative', or 'neutral'")

class DataProcessingRequest(BaseModel):
    upload_id: str
    steps: list
    
class ChangePasswordRequest(BaseModel):
    old_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=10, max_length=128)
    confirm_password: str = Field(min_length=1, max_length=128)
    
class ForgotPasswordRequest(BaseModel):
    email: EmailStr
    
class AnalyticsWorkspaceRequest(BaseModel):
    upload_id: str
    x_cols: List[str] = Field(..., min_items=1, description="List of columns to group by (N-Cols)")
    y_col: str = Field(default="", description="Column to aggregate (can be empty for count)")
    agg_func: str = Field(..., description="Aggregation function (e.g., sum, mean, count)")
    sort_order: str = Field(default="desc", description="asc or desc")
    chart_type: str = Field(default="bar", description="Type of chart: bar, line, pie, scatter, heatmap, sunburst, treemap")
    date_granularity: str = Field(default="M", description="D for Day, W for Week, M for Month, Q for Quarter, Y for Year")
    date_cols: List[str] = Field(default_factory=list, description="Columns confirmed as datetime by profiler")

class ScatterRequest(BaseModel):
    upload_id: str
    x_col: str
    y_col: str
    color_col: str = None  # Naya 3rd variable
    size_col: str = None   # Naya 4th variable

class WorkspaceBoxplotRequest(BaseModel):
    upload_id: str
    x_col: str  # Category (e.g., City)
    y_col: str  # Numeric (e.g., Cost)

class WorkspaceCrosstabRequest(BaseModel):
    upload_id: str
    x_col: str  # Category 1
    y_col: str  # Category 2
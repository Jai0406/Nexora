import pandas as pd
import numpy as np
import config
import re
from sklearn.feature_extraction.text import TfidfVectorizer

def get_basic_stats(df: pd.DataFrame) -> dict:
    """Dataset basic overview extraction"""
    valid_cols = [c for c in df.columns if not re.match(r"^unnamed:\s*\d+$", str(c).strip(), re.I)]
    df = df[valid_cols]

    total_rows = len(df)
    total_cols = len(df.columns)
    total_cells = int(df.size)
    total_missing = int(df.isnull().sum().sum())
    complete_rows = int(len(df.dropna()))
    
    missing_cols_count = int((df.isnull().sum() > 0).sum()) if total_cols > 0 else 0
    empty_rows_count = int(df.isnull().all(axis=1).sum()) if total_rows > 0 else 0

    return {
        "total_rows": total_rows,
        "total_columns": total_cols,
        "total_cells": total_cells,
        "total_missing": total_missing,
        "missing_pct": round((total_missing / total_cells) * 100, 2) if total_cells > 0 else 0,
        "missing_cols_count": missing_cols_count,
        "empty_rows_count": empty_rows_count,
        "complete_rows": complete_rows,
        "complete_rows_pct": round((complete_rows / total_rows) * 100, 2) if total_rows > 0 else 0,
        "duplicate_rows": int(df.duplicated().sum()),
        "memory_usage_kb": round(df.memory_usage(deep=True).sum() / 1024, 2),
    }

def _try_parse_dates(series: pd.Series):
    """Column ko datetime me convert karne ki koshish karta hai.
        Agar >70% values valid date ban jaati hain to converted series return karta hai, warna None."""
        
    if pd.api.types.is_datetime64_any_dtype(series):
        return series

    if pd.api.types.is_numeric_dtype(series) or pd.api.types.is_bool_dtype(series):
        return None

    non_null = series.dropna()
    if non_null.empty:
        return None
    parsed = pd.to_datetime(non_null, errors="coerce", format="mixed", utc = True)
    success_rate = parsed.notna().sum() / len(non_null)

    if success_rate >= 0.7:
        return pd.to_datetime(series, errors="coerce", format="mixed")
    return None

_UNSET = object()

def detect_column_type(series: pd.Series, parsed_dates=_UNSET) -> str:
    """Centralized column semantic type detector: datetime, boolean, numeric, free_text, or categorical."""
    dates = _try_parse_dates(series) if parsed_dates is _UNSET else parsed_dates
    if dates is not None:
        return "datetime"
    if pd.api.types.is_bool_dtype(series):
        return "boolean"
    if pd.api.types.is_numeric_dtype(series):
        return "numeric"

    clean_series = series.dropna().astype(str)
    avg_len = clean_series.str.len().mean() if not clean_series.empty else 0
    unique_ratio = clean_series.nunique() / len(clean_series) if not clean_series.empty else 0
    if avg_len > 50 or (unique_ratio > 0.9 and avg_len > 15):
        return "free_text"
    return "categorical"


def _numeric_column_stats(series: pd.Series) -> dict:
    """Numeric column describe() + zeros + skewness + IQR/outlier detection."""
    clean = series.dropna()
    q1 = float(clean.quantile(0.25)) if len(clean) else None
    q3 = float(clean.quantile(0.75)) if len(clean) else None
    iqr = round(q3 - q1, 4) if q1 is not None and q3 is not None else None

    lower_bound = upper_bound = None
    outlier_count = 0
    if iqr is not None:
        lower_bound = round(q1 - 1.5 * iqr, 4)
        upper_bound = round(q3 + 1.5 * iqr, 4)
        outlier_count = int(((clean < lower_bound) | (clean > upper_bound)).sum())
        
    # Calculate Priority Score for Numeric
    null_pct = round(((len(series) - len(clean)) / len(series)) * 100, 2) if len(series) else 0
    skew_val = abs(float(clean.skew())) if len(clean) > 2 else 0
    outlier_pct_val = round((outlier_count / len(clean)) * 100, 2) if len(clean) else 0
    
    priority_score = (0.4 * min(outlier_pct_val / 10, 1)) + (0.3 * min(skew_val / 3, 1)) + (0.3 * min(null_pct / 40, 1))
    
    # Generate Key Finding Badge
    finding_badge = ""
    if outlier_pct_val > 5: finding_badge = f"{outlier_pct_val}% Outliers"
    elif null_pct > 10: finding_badge = f"{null_pct}% Nulls"
    elif skew_val > 1: finding_badge = f"High Skew ({round(skew_val, 1)})"

    return {
        "describe": {
            "count": int(clean.count()),
            "mean": round(float(clean.mean()), 4) if len(clean) else None,
            "std": round(float(clean.std()), 4) if len(clean) > 1 else None,
            "min": float(clean.min()) if len(clean) else None,
            "25%": q1,
            "50%": float(clean.quantile(0.50)) if len(clean) else None,
            "75%": q3,
            "max": float(clean.max()) if len(clean) else None,
        },
        "zeros_count": int((clean == 0).sum()),
        "zeros_pct": round(((clean == 0).sum() / len(clean)) * 100, 2) if len(clean) else 0,
        "skewness": round(float(clean.skew()), 4) if len(clean) > 2 else None,
        "negative_count": int((clean < 0).sum()),
        "iqr": iqr,
        "outlier_bounds": {"lower": lower_bound, "upper": upper_bound},
        "outlier_count": outlier_count,
        "outlier_pct": outlier_pct_val,
        "priority_score": round(priority_score, 3),
        "finding_badge": finding_badge
    }

def _boolean_column_stats(series: pd.Series) -> dict:
    """Boolean (True/False) column ke liye simple counts —
    numeric stats (quantile) inn columns pe crash karte the, isliye alag branch."""
    clean = series.dropna()
    total = len(clean)
    true_count = int(clean.sum())
    false_count = total - true_count
    return {
        "true_count": true_count,
        "false_count": false_count,
        "true_pct": round((true_count / total) * 100, 2) if total else 0,
        "false_pct": round((false_count / total) * 100, 2) if total else 0,}
    
def _categorical_column_stats(series: pd.Series) -> dict:
    """Categorical (Low Cardinality) column ke liye summary."""
    clean = series.dropna()
    value_counts = clean.value_counts()
    top_values = [
        {"value": str(idx), "count": int(cnt)}
        for idx, cnt in value_counts.head(10).items()]
    
    null_pct = round(((len(series) - len(clean)) / len(series)) * 100, 2) if len(series) else 0
    top_dominance = (int(value_counts.iloc[0]) / len(clean)) * 100 if not value_counts.empty else 0
    
    priority_score = (0.5 * min(null_pct / 40, 1)) + (0.3 * (1 if top_dominance > 80 else 0))
    
    finding_badge = ""
    if null_pct > 10: finding_badge = f"{null_pct}% Nulls"
    elif top_dominance > 80: finding_badge = f"Highly Skewed Cat"

    return {
            "describe": {
            "count": int(clean.count()),
            "unique": int(clean.nunique()),
            "top": str(value_counts.index[0]) if not value_counts.empty else None,
            "freq": int(value_counts.iloc[0]) if not value_counts.empty else None,},
            "top_values": top_values,
            "priority_score": round(priority_score, 3),
            "finding_badge": finding_badge 
        }


def _extract_top_tfidf_words(texts: list, top_n: int = 45, ngram_range=(1, 2), max_df: float = 0.30, exclude_words: set = None) -> list:
    if not texts:
        return []
    vectorizer = TfidfVectorizer(
        stop_words='english',
        ngram_range=ngram_range,
        max_features=300,
        min_df=2 if len(texts) > 25 else 1,
        max_df=max_df if len(texts) > 25 else 1.0)
    try:
        tfidf_matrix = vectorizer.fit_transform(texts)
        scores = tfidf_matrix.sum(axis=0).A1
        words = vectorizer.get_feature_names_out()
        
        filtered_pairs = [
            (w, s) for w, s in zip(words, scores)
            if not (exclude_words and w in exclude_words) and len(w) > 2]
        word_scores = sorted(filtered_pairs, key=lambda x: x[1], reverse=True)[:top_n]
        results = []
        for w, s in word_scores:
            real_count = sum(1 for text in texts if f" {w} " in f" {text.lower()} ")
            if real_count > 0:
                results.append({"word": str(w), "count": real_count, "tfidf_score": round(float(s), 3)})
        results.sort(key=lambda x: x["count"], reverse=True)
        
        return results
    except Exception:
        return []

def _filter_exclusive_sentiment_words(pos_kw: list, neg_kw: list, neu_kw: list) -> tuple:
    """Removes words/phrases repeated across multiple sentiment buckets unless 3x dominant in one bucket."""
    pos_map = {x["word"]: x["count"] for x in pos_kw}
    neg_map = {x["word"]: x["count"] for x in neg_kw}
    neu_map = {x["word"]: x["count"] for x in neu_kw}

    def _keep(word: str, own_count: int, other_counts: list) -> bool:
        max_other = max(other_counts) if other_counts else 0
        if max_other == 0:
            return True
        return own_count >= (3 * max_other)

    pos_clean = [x for x in pos_kw if _keep(x["word"], x["count"], [neg_map.get(x["word"], 0), neu_map.get(x["word"], 0)])]
    neg_clean = [x for x in neg_kw if _keep(x["word"], x["count"], [pos_map.get(x["word"], 0), neu_map.get(x["word"], 0)])]
    neu_clean = [x for x in neu_kw if _keep(x["word"], x["count"], [pos_map.get(x["word"], 0), neg_map.get(x["word"], 0)])]

    return (
        pos_clean if len(pos_clean) >= 5 else pos_kw,
        neg_clean if len(neg_clean) >= 5 else neg_kw,
        neu_clean if len(neu_clean) >= 5 else neu_kw,
    )

def _free_text_column_stats(series: pd.Series, scores=None) -> dict:
    clean = series.dropna().astype(str)
    total = len(clean)

    # VADER 100% rows par. `scores` (main.py ke per-text disk store se) mile to loop skip hota hai.
    # Donut aur Drill-Down same float32 scores use karte hain, isliye counts exactly match karte hain.
    if scores is None or len(scores) != total:
        scores = np.array([config.analyzer.polarity_scores(t)['compound'] for t in clean], dtype=np.float32)
    scores = np.asarray(scores, dtype=np.float32)
    texts_arr = clean.to_numpy(dtype=object)
    pos_mask = scores >= 0.05
    neg_mask = scores <= -0.05
    pos_all = texts_arr[pos_mask].tolist()
    neg_all = texts_arr[neg_mask].tolist()
    neu_all = texts_arr[~(pos_mask | neg_mask)].tolist()
    zero_lexicon_count = int((scores == 0.0).sum())

    # Cap TF-IDF phrase extraction input at 5,000 per bucket for fast initial profiling
    rng_sample = lambda lst: pd.Series(lst).sample(5000, random_state=42).tolist() if len(lst) > 5000 else lst
    pos_texts = rng_sample(pos_all)
    neg_texts = rng_sample(neg_all)
    neu_texts = rng_sample(neu_all)
    sampled = clean.sample(min(5000, total), random_state=42) if total > 5000 else clean

    common_global_vec = TfidfVectorizer(stop_words='english', max_features=15, min_df=0.18)
    try:
        common_global_vec.fit(sampled.tolist())
        generic_domain_words = set(common_global_vec.get_feature_names_out())
    except Exception:
        generic_domain_words = set()
    # For Positive & Negative drivers, prioritize 2-word phrases (bigrams) + distinctive words excluding generic domain noise
    pos_keywords = _extract_top_tfidf_words(pos_texts, 45, ngram_range=(2, 2), max_df=0.5, exclude_words=generic_domain_words)
    if len(pos_keywords) < 15:
        pos_keywords = _extract_top_tfidf_words(pos_texts, 45, ngram_range=(1, 2), max_df=0.25, exclude_words=generic_domain_words)

    neg_keywords = _extract_top_tfidf_words(neg_texts, 45, ngram_range=(2, 2), max_df=0.5, exclude_words=generic_domain_words)
    if len(neg_keywords) < 15:
        neg_keywords = _extract_top_tfidf_words(neg_texts, 45, ngram_range=(1, 2), max_df=0.25, exclude_words=generic_domain_words)

    neu_keywords = _extract_top_tfidf_words(neu_texts, 45, ngram_range=(1, 2), max_df=0.35, exclude_words=generic_domain_words)
    pos_keywords, neg_keywords, neu_keywords = _filter_exclusive_sentiment_words(pos_keywords, neg_keywords, neu_keywords)
    all_keywords = _extract_top_tfidf_words(sampled.tolist(), 45, ngram_range=(1, 2), max_df=0.40)

    return {
        "describe": {
            "count": int(total),
            "unique": int(clean.nunique()),
            "avg_length": round(float(clean.str.len().mean()), 2),
        },
        "top_keywords": all_keywords[:15],
        "sentiment_keywords": {
            "all": all_keywords,
            "positive": pos_keywords,
            "negative": neg_keywords,
            "neutral": neu_keywords,
        },
        "sentiment_distribution": {
            "positive_count": len(pos_all),
            "neutral_count": len(neu_all),
            "negative_count": len(neg_all),
            "positive_pct": round((len(pos_all) / total) * 100, 1) if total else 0,
            "neutral_pct": round((len(neu_all) / total) * 100, 1) if total else 0,
            "negative_pct": round((len(neg_all) / total) * 100, 1) if total else 0,
            "zero_lexicon_pct": round((zero_lexicon_count / total) * 100, 1) if total else 0,
        }
    }
    
def _date_column_stats(series: pd.Series) -> dict:
    """Datetime column ke liye range, weekday distribution, etc."""
    clean = series.dropna()
    if clean.empty:
        return {}

    weekday_counts = clean.dt.day_name().value_counts().to_dict()
    year_mode = clean.dt.year.mode()
    return {
        "min_date": str(clean.min().date()),
        "max_date": str(clean.max().date()),
        "range_days": int((clean.max() - clean.min()).days),
        "weekday_distribution": {k: int(v) for k, v in weekday_counts.items()},
        "most_common_year": int(year_mode.iloc[0]) if not year_mode.empty else None,}

def get_column_profile(df: pd.DataFrame, vader_fn=None) -> dict:
    columns_profile = {}
    for col in df.columns:
        if re.match(r"^unnamed:\s*\d+$", str(col).strip(), re.I):
            continue
        series = df[col]
        non_null_count = int(series.notna().sum())
        null_count = int(series.isna().sum())
        total_count = len(series)

        col_info = {
            "dtype": str(series.dtype),
            "non_null_count": non_null_count,
            "null_count": null_count,
            "null_pct": round((null_count / total_count) * 100, 2) if total_count else 0,
            "nunique": int(series.nunique()),
            "is_constant": bool(series.nunique() <= 1),}

        parsed_dates = _try_parse_dates(series)
        c_type = detect_column_type(series, parsed_dates=parsed_dates)
        col_info["column_type"] = c_type

        if c_type == "datetime":
            col_info.update(_date_column_stats(parsed_dates))
        elif c_type == "boolean":
            col_info.update(_boolean_column_stats(series))
        elif c_type == "numeric":
            col_info.update(_numeric_column_stats(series))
        elif c_type == "free_text":
            clean_series = series.dropna().astype(str)
            ft_scores = vader_fn(col, clean_series.tolist()) if vader_fn else None
            col_info.update(_free_text_column_stats(clean_series, scores=ft_scores))
        else:
            col_info.update(_categorical_column_stats(series))

        columns_profile[col] = col_info
    return columns_profile
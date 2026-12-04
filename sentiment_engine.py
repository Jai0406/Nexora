import os
import re
import glob
import json
import hashlib
import logging
import threading
from collections import Counter
import numpy as np
import pandas as pd
import umap
import hdbscan
from sklearn.cluster import MiniBatchKMeans
from sklearn.decomposition import PCA
from sklearn.feature_extraction.text import CountVectorizer
from sklearn.metrics.pairwise import cosine_distances
from scipy.optimize import linear_sum_assignment
from scipy.sparse import csr_matrix
from profiler import _free_text_column_stats, detect_column_type
from utils import TEMP_DIR
import database
import ai
import config
import warnings
warnings.filterwarnings("ignore", message="n_jobs value 1 overridden to 1 by setting random_state")

_SENTIMENT_LOCKS = {}
_SENTIMENT_LOCKS_GUARD = threading.Lock()

_PII_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
_PII_PHONE_RE = re.compile(r"(?:\+?\d{1,3}[\s-]?)?(?:\(?\d{3,5}\)?[\s-]?)?\d{3,5}[\s-]?\d{4,5}")


def _get_sentiment_lock(lock_key: str) -> threading.Lock:
    with _SENTIMENT_LOCKS_GUARD:
        if lock_key not in _SENTIMENT_LOCKS:
            _SENTIMENT_LOCKS[lock_key] = threading.Lock()
        return _SENTIMENT_LOCKS[lock_key]


def _warmup_umap_numba():
    """Pre-compiles Numba/UMAP kernels in background at startup so first user click has zero JIT lag."""
    try:
        dummy = np.random.default_rng(42).normal(size=(30, 16)).astype(np.float32)
        umap.UMAP(n_neighbors=5, n_components=2, metric="cosine", random_state=42).fit_transform(dummy)
    except Exception:
        pass


def _mask_pii(text: str) -> str:
    """Masks emails and phone numbers before sending sample reviews to external LLM APIs."""
    s = _PII_EMAIL_RE.sub("[EMAIL]", str(text))
    s = _PII_PHONE_RE.sub("[PHONE]", s)
    return s


# ===== Content-Addressed Caches (.npz Stores) =====

def _text_fp(texts: list) -> np.ndarray:
    """Har review ka 64-bit content hash (vectorised, row order preserved)."""
    if not texts:
        return np.zeros(0, dtype=np.uint64)
    return pd.util.hash_array(np.asarray(texts, dtype=object)).astype(np.uint64)


def _fp_digest(fp: np.ndarray) -> str:
    """Order-independent digest: same reviews => same digest."""
    h = hashlib.sha256()
    h.update(str(len(fp)).encode())
    h.update(np.sort(fp).tobytes())
    return h.hexdigest()[:24]


def _file_sig(path: str) -> str:
    st = os.stat(path)
    return f"{st.st_mtime_ns}:{st.st_size}"


def _store_path(upload_id: str, column: str, kind: str) -> str:
    col_hash = hashlib.md5(column.encode()).hexdigest()[:10]
    return os.path.join(TEMP_DIR, f"{upload_id}_{col_hash}_{kind}.npz")


def _load_store(path: str):
    if not os.path.exists(path):
        return None, None
    try:
        with np.load(path) as z:
            return z["keys"], z["vals"]
    except Exception:
        return None, None


def _save_store(upload_id: str, path: str, keys: np.ndarray, vals: np.ndarray):
    order = np.argsort(keys, kind="stable")
    tmp = path[:-4] + ".tmp.npz"
    np.savez(tmp, keys=keys[order], vals=vals[order])
    os.replace(tmp, path)
    database.set_upload_size(upload_id, sum(
        os.path.getsize(f) for f in glob.glob(os.path.join(TEMP_DIR, f"{upload_id}*"))
    ))


def _per_text_cached(upload_id: str, column: str, kind: str, texts: list, fp: np.ndarray, compute_fn):
    """Sirf wo reviews compute hote hain jinka hash store me nahi hai."""
    n = len(texts)
    if n == 0:
        return np.zeros((0,), dtype=np.float32)
    path = _store_path(upload_id, column, kind)
    with _get_sentiment_lock(f"{upload_id}:{column}:{kind}:store"):
        keys, vals = _load_store(path)
        if keys is None or len(keys) == 0:
            keys, vals = None, None
            hit = np.zeros(n, dtype=bool)
        else:
            pos = np.minimum(np.searchsorted(keys, fp), len(keys) - 1)
            hit = keys[pos] == fp

        miss = np.flatnonzero(~hit)
        if miss.size:
            new_keys, first = np.unique(fp[miss], return_index=True)
            new_vals = compute_fn([texts[i] for i in miss[first]])
            if keys is None:
                keys, vals = new_keys, new_vals
            else:
                keys = np.concatenate([keys, new_keys])
                vals = np.concatenate([vals, new_vals])
            order = np.argsort(keys, kind="stable")
            keys, vals = keys[order], vals[order]
            if len(keys) > 2 * n + 1000:
                keep = np.isin(keys, fp)
                keys, vals = keys[keep], vals[keep]
            _save_store(upload_id, path, keys, vals)
        return vals[np.searchsorted(keys, fp)]


def _get_vader_scores(upload_id: str, column: str, texts: list, fp: np.ndarray = None) -> np.ndarray:
    """Stage 0: VADER compound score per review (100% rows), disk-cached by review content."""
    if fp is None:
        fp = _text_fp(texts)

    def _compute(ts):
        return np.array([config.analyzer.polarity_scores(t)["compound"] for t in ts], dtype=np.float32)

    return _per_text_cached(upload_id, column, "vader", texts, fp, _compute)


def _get_bucket_embeddings(upload_id: str, column: str, sentiment_type: str, bucket_texts: list,
                           bucket_fp: np.ndarray = None) -> np.ndarray:
    """Stage 1: Sirf clicked bucket ke uncached reviews ko float16 me encode karta hai."""
    if bucket_fp is None:
        bucket_fp = _text_fp(bucket_texts)

    def _compute(ts):
        return ai._embedding_model.encode(
            ts, batch_size=128, normalize_embeddings=True, show_progress_bar=False
        ).astype(np.float16)

    return _per_text_cached(upload_id, column, "emb", bucket_texts, bucket_fp, _compute).astype(np.float32)


def _prune_sentiment_after_apply(upload_id: str, df_final: pd.DataFrame):
    """Apply ke baad sirf dropped columns ka sentiment cache hataata hai."""
    try:
        cols = {str(c) for c in df_final.columns}
        for ft in database.list_ai_cache_keys(upload_id, "sentiment_"):
            if ft.startswith("sentiment_v2:"):
                col = ft[len("sentiment_v2:"):].rsplit(":", 1)[0]
            elif ft.startswith("sentiment_ref:"):
                col = ft[len("sentiment_ref:"):].rsplit(":", 1)[0]
            elif ft.startswith("sentiment_colstats:"):
                col = ft[len("sentiment_colstats:"):]
            else:
                continue
            if col not in cols:
                database.delete_ai_cache(upload_id, ft)

        meta = database.get_parsed_cache(upload_id, "sentiment_session")
        if isinstance(meta, dict):
            old_keys = list(meta.get("savedKeys") or [])
            keys = [k for k in old_keys if str(k).rsplit(":", 1)[0] in cols]
            sel = meta.get("selectedCol")
            sel_gone = sel is not None and sel not in cols
            if sel_gone:
                meta.pop("selectedCol", None)
                meta.pop("activeSentiment", None)
            if sel_gone and not keys:
                database.delete_ai_cache(upload_id, "sentiment_session")
            elif sel_gone or keys != old_keys:
                meta["savedKeys"] = keys
                database.save_ai_cache(upload_id, "sentiment_session", json.dumps(meta))

        for pattern in (f"{upload_id}_*.npy*", f"{upload_id}_*.hash*"):
            for f in glob.glob(os.path.join(TEMP_DIR, pattern)):
                try:
                    os.remove(f)
                except FileNotFoundError:
                    pass
    except Exception:
        logging.exception("Sentiment cache prune after apply failed")


def _infer_text_only_profile(parquet_path: str, upload_id: str = None) -> dict:
    """SentimentIQ ke liye free-text columns ka lightweight 3-layer cached profile."""
    src_sig = _file_sig(parquet_path)
    if upload_id:
        obj = database.get_parsed_cache(upload_id, "sentiment_profile")
        if isinstance(obj, dict) and obj.get("src_sig") == src_sig and isinstance(obj.get("columns"), dict):
            return obj["columns"]

    df = pd.read_parquet(parquet_path)
    cols_profile = {}
    for col in df.columns:
        if re.match(r"^unnamed:\s*\d+$", str(col).strip(), re.I):
            continue
        s = df[col]
        nunique = int(s.nunique())
        if nunique <= 1 or detect_column_type(s) != "free_text":
            continue
        clean_s = s.dropna().astype(str)
        
        if not clean_s.empty:
            texts = clean_s.tolist()
            fp = _text_fp(texts)
            digest = _fp_digest(fp)
            stats_key = f"sentiment_colstats:{col}"
            stats = None
            if upload_id:
                cobj = database.get_parsed_cache(upload_id, stats_key)
                if isinstance(cobj, dict) and cobj.get("digest") == digest and isinstance(cobj.get("stats"), dict):
                    stats = cobj["stats"]
            if stats is None:
                scores = _get_vader_scores(upload_id, col, texts, fp) if upload_id else None
                stats = _free_text_column_stats(clean_s, scores=scores)
                if upload_id:
                    database.save_ai_cache(upload_id, stats_key, json.dumps({"digest": digest, "stats": stats}))
            cols_profile[col] = {
                "column_type": "free_text",
                "nunique": nunique,
                "is_constant": False,
                "non_null_count": int(s.notna().sum()),
                **stats
            }
    if upload_id:
        database.save_ai_cache(upload_id, "sentiment_profile", json.dumps({"src_sig": src_sig, "columns": cols_profile}))
    return cols_profile


# ===== Hierarchical Clustering & c-TF-IDF =====

def _diverse_sample_indices(embeddings: np.ndarray, max_samples: int = 2500) -> np.ndarray:
    """MiniBatchKMeans diverse sampling so rare themes are represented in the UMAP/HDBSCAN sample."""
    n = len(embeddings)
    if n <= max_samples:
        return np.arange(n)

    k = min(150, max(10, n // 4))
    mbk = MiniBatchKMeans(n_clusters=k, random_state=42, batch_size=512, n_init=3)
    cluster_ids = mbk.fit_predict(embeddings)
    centers = mbk.cluster_centers_

    chosen = set()
    for cid in range(k):
        members = np.where(cluster_ids == cid)[0]
        if len(members) > 0:
            dists = cosine_distances(embeddings[members], centers[cid:cid + 1]).ravel()
            chosen.add(int(members[int(np.argmin(dists))]))

    rng = np.random.default_rng(42)
    remaining = np.setdiff1d(np.arange(n), np.fromiter(chosen, dtype=int))
    need = max(0, max_samples - len(chosen))
    if need > 0 and len(remaining) > 0:
        extra = rng.choice(remaining, min(need, len(remaining)), replace=False)
        chosen.update(int(x) for x in extra)

    return np.array(sorted(chosen), dtype=int)


def _assign_hierarchical_clusters(embeddings: np.ndarray):
    """Stage 1: Diverse sample -> 1x UMAP (5D + 2D) -> Dual HDBSCAN (eom parent cards + leaf sub-groups)."""
    n = len(embeddings)
    if n < 20:
        return np.full(n, -1), np.full(n, -1), None, None, {}, []

    sample_idx = _diverse_sample_indices(embeddings, max_samples=2500)
    sample = embeddings[sample_idx]
    n_neighbors = min(15, len(sample) - 1)

    um_5d = umap.UMAP(
        n_neighbors=n_neighbors, n_components=5, metric="cosine", init="random", random_state=42
    ).fit_transform(sample)
    um_2d = PCA(n_components=2, random_state=42).fit_transform(um_5d)

    # 1. Macro HDBSCAN (eom) -> Parent Cards
    macro_mcs = max(8, int(len(sample) * 0.02))
    macro_labels = hdbscan.HDBSCAN(
        min_cluster_size=macro_mcs, metric="euclidean", cluster_selection_method="eom"
    ).fit_predict(um_5d)

    parent_ids = sorted([int(l) for l in set(macro_labels) if l != -1])
    if not parent_ids:
        return np.full(n, -1), np.full(n, -1), None, None, {}, []

    parent_cents = np.vstack([sample[macro_labels == l].mean(axis=0) for l in parent_ids])
    parent_thr = np.array([
        np.percentile(cosine_distances(sample[macro_labels == l], parent_cents[i:i + 1]).ravel(), 92)
        for i, l in enumerate(parent_ids)
    ])

    d_parent = cosine_distances(embeddings, parent_cents)
    nearest_p = d_parent.argmin(axis=1)
    assigned_parent = np.where(d_parent[np.arange(n), nearest_p] <= parent_thr[nearest_p], nearest_p, -1)

    # 2. Micro HDBSCAN (leaf) -> Sub-groups mapped to parent card via majority vote
    micro_mcs = max(4, int(len(sample) * 0.007))
    micro_labels = hdbscan.HDBSCAN(
        min_cluster_size=micro_mcs, metric="euclidean", cluster_selection_method="leaf"
    ).fit_predict(um_5d)

    leaf_ids = sorted([int(l) for l in set(micro_labels) if l != -1])
    assigned_sub = np.full(n, -1)
    sub_to_parent = {}

    if leaf_ids:
        valid_leaf_ids = []
        leaf_cents_list = []
        leaf_thr_list = []
        sample_assigned_parents = assigned_parent[sample_idx]

        for lid in leaf_ids:
            mask_l = (micro_labels == lid)
            p_votes = [int(p) for p in sample_assigned_parents[mask_l] if p >= 0]
            if not p_votes:
                continue
            maj_parent = Counter(p_votes).most_common(1)[0][0]
            sub_idx_num = len(valid_leaf_ids)
            valid_leaf_ids.append(lid)
            sub_to_parent[sub_idx_num] = maj_parent
            c_vec = sample[mask_l].mean(axis=0)
            leaf_cents_list.append(c_vec)
            leaf_thr_list.append(
                np.percentile(cosine_distances(sample[mask_l], c_vec.reshape(1, -1)).ravel(), 92)
            )

        if leaf_cents_list:
            sub_cents = np.vstack(leaf_cents_list)
            sub_thr = np.array(leaf_thr_list)
            d_sub = cosine_distances(embeddings, sub_cents)
            nearest_s = d_sub.argmin(axis=1)
            assigned_sub = np.where(d_sub[np.arange(n), nearest_s] <= sub_thr[nearest_s], nearest_s, -1)
        else:
            sub_cents = None
    else:
        sub_cents = None

    vis_cap = min(650, len(sample))
    scatter_pts = [
        {
            "x": round(float(um_2d[i, 0]), 3),
            "y": round(float(um_2d[i, 1]), 3),
            "cluster": int(assigned_parent[sample_idx[i]]),
            "sub_cluster": int(assigned_sub[sample_idx[i]])
        }
        for i in range(vis_cap)
    ]
    return assigned_parent, assigned_sub, parent_cents, sub_cents, sub_to_parent, scatter_pts


def _extract_full_ctfidf(texts: list, labels: np.ndarray, top_n: int = 12) -> dict:
    """Stage 3: Runs c-TF-IDF over 100% of cluster members using sparse indicator matrix & global term IDF."""
    unique_labels = sorted([int(l) for l in set(labels)])
    if not unique_labels or not texts:
        return {}

    try:
        max_df_val = 0.30 if len(texts) >= 20 else 1.0
        cv = CountVectorizer(stop_words="english", ngram_range=(1, 2), max_features=1200, min_df=1, max_df=max_df_val)
        dtm = cv.fit_transform(texts)
        words = cv.get_feature_names_out()

        label_to_row = {lbl: idx for idx, lbl in enumerate(unique_labels)}
        row_ind = [label_to_row[int(l)] for l in labels]
        col_ind = np.arange(len(texts))
        indicator = csr_matrix((np.ones(len(texts), dtype=np.float32), (row_ind, col_ind)), shape=(len(unique_labels), len(texts)))

        tf_per_class = (indicator @ dtm).toarray()
        total_words_per_class = np.maximum(tf_per_class.sum(axis=1, keepdims=True), 1.0)
        global_term_freq = np.maximum(tf_per_class.sum(axis=0), 1.0)
        avg_words_per_class = float(tf_per_class.sum()) / len(unique_labels)

        idf = np.log(1.0 + (avg_words_per_class / global_term_freq))
        ctfidf = (tf_per_class / total_words_per_class) * idf

        result = {}
        for lbl, r_idx in label_to_row.items():
            scores = ctfidf[r_idx]
            counts = tf_per_class[r_idx]
            ranked = sorted(
                [(str(words[j]), int(counts[j]), float(scores[j])) for j in range(len(words)) if counts[j] > 0],
                key=lambda x: (x[2], x[1]),
                reverse=True
            )[:top_n]
            result[lbl] = [{"word": w, "count": cnt, "score": round(sc, 4)} for w, cnt, sc in ranked]
        return result
    except Exception:
        return {lbl: [] for lbl in unique_labels}


def _match_clusters_one_to_one(new_clusters: list, old_clusters: list) -> dict:
    """Stage 4: One-to-one Hungarian assignment using ONLY true LLM-named clusters."""
    eligible_old = [
        o for o in (old_clusters or [])
        if o.get("is_ai_named") is True and o.get("title") and o.get("_sig_centroid")
    ]
    if not new_clusters or not eligible_old:
        return {}

    n_new, n_old = len(new_clusters), len(eligible_old)
    sim_matrix = np.zeros((n_new, n_old), dtype=np.float32)

    for i, nc in enumerate(new_clusters):
        nv = np.array(nc.get("_sig_centroid", []), dtype=np.float32).reshape(1, -1)
        for j, oc in enumerate(eligible_old):
            ov = np.array(oc.get("_sig_centroid", []), dtype=np.float32).reshape(1, -1)
            if nv.size > 0 and nv.shape == ov.shape:
                sim_matrix[i, j] = float(1.0 - cosine_distances(nv, ov)[0][0])

    row_ind, col_ind = linear_sum_assignment(-sim_matrix)
    matched_map = {}
    for r, c in zip(row_ind, col_ind):
        cos_sim = float(sim_matrix[r, c])
        new_sz = max(1, int(new_clusters[r].get("size", 1)))
        old_sz = max(1, int(eligible_old[c].get("size", 1)))
        size_diff_pct = abs(new_sz - old_sz) / old_sz
        if cos_sim >= 0.82 and size_diff_pct <= 0.12:
            matched_map[r] = eligible_old[c]
    return matched_map


def _strip_internal_signatures(payload_dict: dict) -> dict:
    """Removes internal _sig_* fields before sending clean JSON to frontend."""
    clean = dict(payload_dict)
    clean.pop("_fp_digest", None)
    clean.pop("_src_sig", None)
    clean["clusters"] = [
        {k: v for k, v in c.items() if not k.startswith("_sig_")}
        for c in payload_dict.get("clusters", [])
    ]
    if "minor_themes" in clean:
        clean["minor_themes"] = [
            {k: v for k, v in c.items() if not k.startswith("_sig_")}
            for c in payload_dict.get("minor_themes", [])
        ]
    return clean
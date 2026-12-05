# Nexora

**An enterprise data-analytics workspace for teams: profile a dataset, explore it visually, clean it, ask questions in plain English, mine customer feedback for themes, and share the work with colleagues, all under admin-controlled AI and storage governance.**

Nexora is a multi-user SaaS backend built on FastAPI. Analysts upload a CSV or Excel file and move through one connected flow:

```
Upload → Data Profiler → Analytics Workspace → Data Processing → Orion AI Analyst → SentimentIQ
                    ↘ Notes / Insights at every step ↙        ↘ Share with colleagues ↙
```

Around that flow sit the platform features that make it usable inside an organisation: role-based access, onboarding by email, notifications, profile management, **AI governance** (per-user daily quota and on/off switch) and **storage governance** (visibility and clean-up of disk usage).

---

## Table of Contents

1. [Feature Overview](#1-feature-overview)
2. [Architecture](#2-architecture)
3. [Project Structure](#3-project-structure)
4. [Tech Stack](#4-tech-stack)
5. [Dataset Lifecycle and Storage Model](#5-dataset-lifecycle-and-storage-model)
6. [Feature Deep Dives](#6-feature-deep-dives)
   - 6.1 Authentication, Roles and Onboarding
   - 6.2 Data Profiler
   - 6.3 Analytics Workspace
   - 6.4 Data Processing
   - 6.5 Orion AI Analyst
   - 6.6 SentimentIQ
   - 6.7 Notes / Saved Insights
   - 6.8 Dataset Sharing Across the Organisation
   - 6.9 Notifications and Email
   - 6.10 User Profiles
   - 6.11 AI Governance
   - 6.12 Storage Governance
   - 6.13 Developer CLI
7. [Security Model](#7-security-model)
8. [Setup and Configuration](#8-setup-and-configuration)
9. [API Map](#9-api-map)
10. [Design Principles](#10-design-principles)

---

## 1. Feature Overview

| Area | What it gives the user |
|---|---|
| **Data Profiler** | One upload produces a full health report: stats, per-column profile, automatic charts, quality flags and a prioritised list of problem columns. |
| **Analytics Workspace** | A drag-and-build chart playground: group-by charts, scatter, boxplots, crosstabs, correlation heatmaps, hierarchy charts, keyword drill-down. Layouts are saved. |
| **Data Processing** | A step-by-step cleaning pipeline (a catalogue of operations) with live preview, undo/redo state and a safe "apply" that creates a cleaned version. |
| **Orion AI Analyst** | Executive summary with a data-quality grade, plus natural-language questions that are converted into charts. |
| **SentimentIQ** | Voice-of-Customer analysis for free-text columns: sentiment split, semantic theme clusters with sub-themes, keyword drivers, optional AI naming and advice. |
| **Notes** | Pin written insights against a dataset and review them globally. |
| **Sharing** | Share a dataset with a colleague without copying the file, and choose which work goes with it. |
| **Notifications and Mail** | In-app notification centre plus transactional email (welcome, reset, quota warning). |
| **Profile Management** | Analysts edit personal data; admins edit organisational data. Strictly separated. |
| **AI Governance** | Daily AI quota per user, admin kill-switch, status lights, usage analytics and exports. |
| **Storage Governance** | Per-user storage quota view, admin dashboard of who uses what, stale-file detection and one-click purge. |

---

## 2. Architecture

```
                         ┌────────────────────────────────────────────┐
   Browser (SPA)  ─────▶ │ FastAPI app (main.py)                      │
                         │  • GZip, security headers, request logger  │
                         │  • slowapi rate limiter                    │
                         │  • Routers: auth · admin · datasets ·      │
                         │             analytics · orion_ai           │
                         └───────┬───────────────┬────────────────────┘
                                 │               │
              ┌──────────────────▼───┐   ┌───────▼───────────────────────────┐
              │ SQLite (WAL mode)    │   │ TEMP_DIR (file store)             │
              │ users, uploads,      │   │ <id>.parquet                      │
              │ ai_cache, insights,  │   │ <id>_cleaned.parquet              │
              │ pipelines, usage     │   │ <id>_<col>_vader.npz / _emb.npz   │
              │ logs, notifications  │   │ generated PDF reports             │
              └──────────────────────┘   └───────────────────────────────────┘
                                 │
              ┌──────────────────▼──────────────────────────────────────────┐
              │ Compute / AI layer                                          │
              │  profiler.py · visuals.py · sentiment_engine.py (local ML)  │
              │  ai.py → multi-provider LLM fallback chains                 │
              └─────────────────────────────────────────────────────────────┘
```

Key architectural choices:

- **Parquet as the working format.** Every upload is converted once to Parquet. All later reads (charts, groupby, scatter) load only the columns they need.
- **SQLite as the control plane.** Users, ownership, sessions, caches, notes, usage logs and notifications live in one SQLite database running in WAL mode.
- **Local ML first, LLM last.** Heavy analysis (sentiment, embeddings, clustering, keyword extraction) runs locally. LLMs are called only for naming, narrative and natural-language routing, and only on explicit user action.
- **Cache everything that is expensive and deterministic**, and key caches by *content*, not by timestamps or IDs (see SentimentIQ).

---

## 3. Project Structure

```
main.py                 App factory, middleware, lifespan warm-up, router registration
config.py               Limits, editable-field whitelists, NLP setup, LLM model lists,
                        cleaning-operation registry, request schemas
database.py             SQLite schema, migrations, all queries (users, uploads, sharing,
                        cache, quota, notifications, governance analytics)
auth.py                 Password hashing, JWT cookies, role dependencies
utils.py                Ownership checks, path resolution, AI-quota context manager,
                        bounded session saves, profile payload builder
profiler.py             Column type detection and statistical profiling
visuals.py              Chart payload builders, workspace charts, PDF report
sentiment_engine.py     SentimentIQ engine: content-addressed caches, embeddings,
                        hierarchical clustering, c-TF-IDF, cluster matching
ai.py                   LLM callers and fallback chains
mailer.py               HTML transactional emails
dev_cli.py              Terminal tool for developers/ops

routers/
  auth.py               Login, logout, profile, password flows, usage and notifications
  admin.py              User management, AI governance, storage governance
  datasets.py           Upload, sessions, processing, PDF export, sharing
  analytics.py          Workspace charts, drill-down, notes
  orion_ai.py           Orion AI Analyst and SentimentIQ endpoints
```

---

## 4. Tech Stack

| Layer | Technology |
|---|---|
| Web framework | FastAPI, Starlette, GZip middleware |
| Rate limiting | slowapi |
| Auth | JWT in HttpOnly cookie, bcrypt via passlib |
| Database | SQLite (WAL, foreign keys on) |
| Data | pandas, NumPy, PyArrow (Parquet), openpyxl |
| Local NLP / ML | VADER sentiment, scikit-learn (TF-IDF, MiniBatchKMeans, PCA), sentence-transformers (multilingual embeddings), UMAP, HDBSCAN, SciPy |
| LLM providers | Groq, OpenRouter, Google Gemini, GitHub Models (with automatic fallback) |
| Reports | matplotlib (headless), ReportLab |
| Email | SMTP over SSL, HTML templates |

---

## 5. Dataset Lifecycle and Storage Model

**Upload**
1. File is streamed in chunks and rejected if it exceeds the configured size limit.
2. CSV is read with encoding fallbacks; Excel is read with openpyxl.
3. Columns are normalised to strings, "Unnamed" index columns are dropped, mixed-type text columns are made Parquet-safe.
4. Saved as `<upload_id>.parquet` and registered in the `uploads` table with owner, filename (made unique per user) and size.
5. Optionally a full profile is computed immediately; otherwise it is computed on first open.

**Versions.** The original file is never modified. Applying a processing pipeline writes `<upload_id>_cleaned.parquet` atomically (temp file then replace). Every read path resolves "the active file" in a fixed order: own cleaned → own original → shared-source cleaned → shared-source original.

**Sessions.** Each feature saves its own state as a JSON blob in an `ai_cache` table keyed by `(upload_id, feature_type)`: profiler, workspace layout, Orion chat, SentimentIQ session. Features are independent: discarding one never touches another. Notably, discarding the profiler does **not** delete the Orion executive summary, so a user never loses an AI result they have already "paid" a quota unit for.

**Deletion** cascades properly: deleting an upload removes its metadata, caches, notes, pipelines, Parquet files and any content-addressed `.npz` stores, and also removes colleagues' shared pointers to it.

---

## 6. Feature Deep Dives

### 6.1 Authentication, Roles and Onboarding

- **Login** with either the short User ID or the registered email. Rate-limited per IP.
- **Session** is a signed JWT stored in an `HttpOnly`, `Secure`, `SameSite=Strict` cookie with a configurable lifetime. Expired, malformed or orphaned tokens (account deleted) each return a specific 401.
- **Two roles:** `analyst` and `admin`. Admin-only routes are guarded by a dedicated dependency. The system is designed around a single admin; every account created afterwards is an analyst.
- **Onboarding flow.** An admin enters first name, last name and email. The system:
  1. Generates a unique 4-letter, SAP-style User ID from the name (several name-combination patterns are tried before a numeric suffix is used as a last resort).
  2. Creates the account with a random throw-away password hash.
  3. Creates a one-time setup token valid for 24 hours.
  4. Emails a welcome message containing the User ID and an "Activate & Set Password" link.
  5. If email delivery fails, the admin is told, and the link is available as a manual fallback.
- **Password reset** uses the same token mechanism with a short 15-minute expiry. **Change password** requires the current password, rejects reuse and logs the user out.
- Expired tokens are purged on startup and deleted on use.

### 6.2 Data Profiler

The first thing a user sees after upload. It answers: *"What is in this file and what is wrong with it?"*

**Dataset overview:** rows, columns, cells, missing cells and percentage, columns with missing values, fully empty rows, complete rows, duplicate rows, memory footprint.

**Semantic column typing.** Each column is classified once, in one central place, as one of: `datetime`, `boolean`, `numeric`, `categorical` or `free_text`.
- Date detection tries to parse a text column and accepts it as a date only if the large majority of values parse. The same function is reused by the workspace so a column is never a date in one screen and text in another.
- Long, mostly-unique text is separated from low-cardinality categories, which is what lets the product route review-style columns to SentimentIQ automatically.

**Per-type profiling**

| Type | What is computed |
|---|---|
| Numeric | Describe statistics, zeros, negatives, skewness, IQR fences and outlier counts |
| Categorical | Top values, unique count, dominance of the top value |
| Boolean | True/False counts and shares |
| Datetime | Range, span in days, weekday distribution, most common year |
| Free text | Sentiment split, keyword extraction (overall and per sentiment), average length |

**Priority score and finding badge.** Each numeric/categorical column gets a priority score blended from outliers, skewness and missingness, plus a short human badge ("High Skew", "Nulls", "Outliers"). Charts, the heatmap column selection and the PDF all sort by this score, so the most problematic columns surface first.

**Automatic charts.** From the profile, the backend builds payloads ready for the front-end chart library: missing-values bar, column-type pie, histograms (exact counts for discrete columns, bins for continuous), boxplot summaries, categorical pie/bar with an "Other" bucket, boolean pies, monthly timelines, correlation heatmaps (with and without booleans) and sentiment keyword bar charts.

**Free-text keyword intelligence.** Keywords are extracted with TF-IDF, preferring two-word phrases, with generic domain words filtered out, and then **separated by sentiment**. Words that appear in several sentiment buckets are removed unless clearly dominant in one, so "Positive drivers" and "Negative drivers" are genuinely different lists.

**Duplicates, value explorer and bins.** Users can open a sample of duplicate rows, list all values of a column with counts and percentages, and click a histogram bin to see the exact values inside it.

**PDF report.** One click generates a multi-page report with the dataset summary and a mini chart for each of the highest-priority columns, rendered headless in memory.

**Session handling.** The profile is computed once, saved, and reloaded from cache on later opens. A saved profile can also be discarded independently.

### 6.3 Analytics Workspace

A self-service BI canvas on top of the active dataset.

- **Group-by charts.** The user picks dimension columns, a measure and an aggregation (from a whitelisted set). Supported visuals include bar, line, pie, sunburst and treemap, plus heatmap. Date columns can be bucketed by day, week, month, quarter or year. Results are sorted, capped to a maximum number of buckets, and the long tail is rolled into a combined "Others" bar for additive aggregations so totals stay honest.
- **Chart safeguards.** A validation layer prevents unreadable combinations (for example, a pie with too many slices) and returns a clear message instead of a broken chart.
- **Hierarchy charts.** Sunburst and treemap payloads are built as a recursive tree from the selected dimensions.
- **Scatter plots.** Optional colour and size dimensions; infinite and null values are cleaned out; large datasets are sampled deterministically to a point cap; colour categories beyond the top few collapse into "Other".
- **Category boxplots.** Five-number summary and outliers computed per category on the server.
- **Cross-tabs.** Category-by-category matrix for heatmaps or stacked bars, with the largest categories kept and the rest combined.
- **Custom correlation heatmap.** Any chosen numeric columns, optionally including boolean columns (converted to 0/1 so the same correlation maths gives a point-biserial result).
- **Keyword drill-down.** From a keyword in a text column, show how matching rows distribute over another column. The keyword is tokenised and matched safely (regex-escaped).
- **Saved layouts.** The arrangement of charts is saved per dataset with a size cap, and reloaded with the column schema so the UI can rebuild instantly. The schema comes from the profiler cache when available, avoiding a re-scan.
- Every query reads **only the columns it needs** from Parquet.

### 6.4 Data Processing

A no-code cleaning pipeline.

- A **registry of operations** (single source of truth in configuration) covers: dropping nulls/columns/duplicates/outliers, filling values, advanced imputation, replacing values, renaming, type changes, label and one-hot encoding, standard and min-max scaling, date-part extraction, outlier capping, binning, math columns, row filtering, text normalisation, NLP text cleaning, column splitting, empty-to-null and null-threshold dropping.
- **Preview** applies the steps in memory to the original file and returns row/null/duplicate deltas and the first rows, so the user sees the effect before committing.
- **Fault tolerance:** each step runs independently. A step that fails or is unknown is reported as *skipped with the reason* and the rest of the pipeline continues.
- **Pipeline state** (the ordered list of steps) is saved separately, supporting undo/redo and resuming after a tab change.
- **Apply** always runs from the **original** file (so re-applying never compounds earlier changes), writes the cleaned version atomically, updates storage accounting, and invalidates stale derived data:
  - the generic AI/profile caches for that dataset are cleared, and
  - SentimentIQ's cache pruning runs, removing results only for columns that no longer exist.

### 6.5 Orion AI Analyst

Orion is the assistant layer. It is deliberately **cheap, cached and schema-only wherever possible.**

**Executive Story**
- Produces a data-quality grade and a short executive summary.
- The result is cached per dataset; asking again returns the cached story **without consuming quota**.
- The LLM never receives raw rows. It receives dataset statistics and a *trimmed* column profile: the most important columns in full, long tails summarised as a one-line overview, and free-text columns reduced to a handful of top sentiment drivers.

**Natural-language query → chart**
- The user types a question such as "average rating by city".
- The model receives **only column names and types**, never data, and returns a structured group-by configuration (group column, aggregate column, function, chart type, sort).
- The backend validates the result against the real schema, repairing or rejecting hallucinated columns, and falls back to `count` where appropriate. The front-end then executes the config through the normal workspace endpoint, so Orion-created charts are indistinguishable from hand-built ones.

**Session persistence.** Chat history is saved per dataset with a size cap.

**Resilient multi-provider routing (`ai.py`)**
- Three routing profiles, each with its own provider order and model lists:
  - *Fast NL engine:* cheapest and quickest first, escalating upward.
  - *VoC engine:* strongest comprehension first, falling back downward.
  - *Deep engine:* highest-quality narrative models first.
- Every call is wrapped in a hard timeout so a slow provider cannot stall the chain. Providers without a configured key are skipped automatically.
- JSON output is enforced and markdown fences are stripped; empty or malformed responses count as failures and trigger the next fallback.
- Each response carries metadata (engine used, tier, time taken) and the terminal logs a PRIMARY / FALLBACK trace for observability.
- Reasoning-style models are configured so they cannot burn their whole token budget on hidden thinking.

### 6.6 SentimentIQ

SentimentIQ turns a column of thousands of free-text reviews into a small number of understandable themes. Its defining design goal: **do the heavy work locally, do it once, and never redo it unless the data genuinely changed.**

#### The pipeline

| Stage | What happens | Cost |
|---|---|---|
| **0. Sentiment scoring** | Every review in the column is scored with VADER (100% of rows, no sampling) and bucketed into positive / neutral / negative. | Local, cached |
| **1. Bucket embeddings** | Only the reviews in the *bucket the user clicked* are embedded with a multilingual sentence-embedding model. | Local, cached, on demand |
| **2. Hierarchical clustering** | Diverse sample → UMAP → two HDBSCAN passes (parent themes and sub-themes) → all reviews assigned back to clusters. | Local |
| **3. Theme keywords** | c-TF-IDF over **100% of the members** of every cluster gives distinctive words and phrases per theme. | Local |
| **4. AI naming and advice** | Optional. One LLM call names the themes and writes the executive summary and recommended action. | Quota-metered, manual button |

Stages 0 to 3 involve **zero LLM calls and zero quota**. The user gets useful, labelled clusters (auto-titled from their top phrases) before ever touching AI.

#### Clustering design (why the results are good *and* fast)

- **Diverse sampling instead of random sampling.** For large buckets, a fast k-means pass picks representative reviews from every region of the embedding space, then tops up randomly. Rare themes are therefore represented in the sample rather than lost.
- **UMAP once, on the sample.** The expensive dimensionality reduction runs one time on the sample (a low-dimensional version for clustering and a 2-D projection for the scatter visual).
- **Two HDBSCAN views of the same space.**
  - *Macro (excess-of-mass)* produces a small number of broad parent themes, the cards the user reads first.
  - *Micro (leaf)* produces fine-grained sub-groups, each attached to the parent theme that most of its members belong to (majority vote).
- **Assign everything back.** Every review, not only the sample, is assigned to the nearest theme if it is close enough; otherwise it goes to an honest **"Other / noise"** group that is reported with its own size, keywords and examples rather than being forced into a theme.
- **Representative reviews** for each theme are the ones closest to the theme's centre.
- **Main vs minor themes.** The largest themes are shown prominently; the rest are listed as minor themes so the page stays readable.
- **Sparse, vectorised c-TF-IDF.** Per-cluster term statistics are computed with a sparse indicator matrix rather than per-cluster loops, so scoring every member of every cluster remains fast.
- **Small data is handled gracefully.** Very small buckets skip clustering and fall back to a single general-feedback group.
- **Deterministic.** Seeds are fixed, so the same data gives the same clusters.

#### Smart caching: how heavy changes never "blow the cache"

This is the core of SentimentIQ. Caching works in **five complementary layers**, and every one is keyed by *content*, not by upload ID, timestamp or row position.

**Layer 1: Per-review content-addressed store (`.npz`).**
- Each review is hashed to a 64-bit fingerprint. VADER scores and embeddings are stored in sorted key/value files, one per upload + column + kind.
- When SentimentIQ needs scores or embeddings, it looks up all fingerprints in one vectorised search and computes **only the reviews it has never seen**.
- Consequences:
  - Adding rows → only the new rows are embedded.
  - Removing or reordering rows → nothing is recomputed.
  - Editing a few reviews → only those are recomputed.
  - Duplicate reviews are computed once.
- Embeddings are stored in half precision to keep disk usage small. Stores are written atomically (temp file then replace) and the store is pruned if it grows far beyond what the current data needs.
- Disk usage of these files is fed back into the storage-governance accounting.

**Layer 2: Order-independent column digest.**
- A digest is computed from the sorted set of review fingerprints. If a column's reviews are the same set, the cached per-column statistics (sentiment split, keywords) are reused immediately, even if the file was re-saved or the rows were shuffled.

**Layer 3: Source-file signature.**
- The lightweight SentimentIQ column profile and cluster reports remember a cheap signature of the Parquet file. If the file is untouched, the cached result is returned instantly with no recomputation.

**Layer 4: Bucket digest on cluster reports.**
- Even when the file *has* changed (for example a different column was cleaned), SentimentIQ re-derives the clicked bucket and compares its digest with the stored one. If the bucket's reviews are identical, the stored report is reused and merely re-stamped, so **unrelated edits never trigger re-clustering.**

**Layer 5: AI-name preservation across re-clustering.**
- If a bucket *did* change enough to be re-clustered, the new themes are compared to the previous report's AI-named themes using a **one-to-one (Hungarian) assignment** on theme centroids, guarded by a size-similarity check so a theme is only inherited if it is genuinely the same theme.
- Matched themes keep their AI-given title and insight; only genuinely new themes fall back to auto-labels.
- If all themes match and the bucket has not changed much, the previous executive summary and advice are **restored too**, so the user does not have to spend another AI call.
- Only themes that were truly named by the LLM are eligible, so auto-generated labels are never mistaken for AI work.

**Supporting mechanics**
- **Surgical invalidation.** After a processing pipeline is applied, SentimentIQ prunes cached reports, stats and session pointers **only for columns that were removed**, and clears legacy sidecar files. The content-addressed stores are left in place, because a review that still exists is still valid.
- **Per-key locks.** Concurrent requests for the same upload/column/bucket queue behind a lock, so the same heavy computation never runs twice in parallel (important with double-clicks and shared use).
- **Startup warm-up.** UMAP's JIT-compiled kernels are pre-compiled in a background thread at server start, so the first user click has no compile lag.
- **Cache keys are namespaced and versioned** (for example, a `sentiment_v2` prefix), which allows a future algorithm change to be rolled out without stale results.
- **Independent session.** SentimentIQ has its own saved session, discardable without affecting any other feature.

#### Privacy for the AI step
- Before any review text is sent to an external LLM, **emails and phone numbers are masked**.
- Only a few short sample reviews per theme, plus top keywords and sizes, are sent: never the whole dataset.
- The model is instructed to reuse the exact sizes and percentages supplied rather than recalculating them.

#### Consistency across the product
- The sentiment donut in the profiler and the SentimentIQ drill-down read **the same stored scores**, so their counts always match.
- A "zero-lexicon" indicator reports how many reviews VADER could not score at all, an honest signal about how reliable a lexicon approach is for that dataset's language.

### 6.7 Notes / Saved Insights

- Users can attach written insights to a dataset from the profiler and workspace.
- A global view lists all notes across all of the user's datasets.
- Notes can be edited or deleted; every update is checked against ownership so one user can never modify another's notes.
- Note length is capped.
- Notes are included when a dataset is shared with the profiler or workspace option.

### 6.8 Dataset Sharing Across the Organisation

Designed so that sharing is **cheap, safe and revocable**.

**How it works**
- The owner shares by entering a colleague's **email or User ID**.
- Instead of copying the data file, Nexora creates a lightweight **pointer record** for the recipient that references the owner's dataset. No duplicate Parquet file, no duplicate storage.
- The owner chooses **what travels with the dataset**: profiler results (and the executive summary), workspace layout, and/or Orion session. Selected saved sessions are copied into the recipient's own space, along with saved notes when profiler or workspace is included.

**Rules**
- Only the **original owner** can share (no re-sharing chains).
- A dataset cannot be shared with oneself, and the same dataset cannot be shared twice with the same person.
- The recipient is notified in-app, and the shared dataset is clearly labelled with the sender.

**Copy-on-write**
- Recipients read the owner's active file through the pointer. If the recipient runs their own processing pipeline, Nexora writes **their own cleaned version** instead of changing the owner's data. Their analysis never alters the original.
- The recipient's own sessions, notes and caches are independent of the owner's.

**Revocation and cleanup**
- The owner can list all outgoing shares and revoke any of them; the recipient's shared copy, sessions and files are removed, and they are notified.
- A recipient can remove a shared dataset from their own list.
- If the owner deletes the dataset, all pointers to it are cascaded away.

**Governance interplay**
- Pointer records carry no file size, so shared datasets do not double-count storage.
- Admin purges and user deletion cascade correctly through shares.

### 6.9 Notifications and Email

**In-app notifications** are stored per user and shown in a notification centre with unread state and a "mark all read" action. Each notification carries a *link target* so a click can jump to the relevant screen (for example the file manager or usage page). Events include:
- A dataset was shared with you / your access was revoked.
- Your AI usage reached the warning level.
- An admin enabled or disabled your AI access.

**Email** (SMTP over SSL, branded HTML, user content escaped):
- **Welcome** email with the user's official System ID and activation link.
- **Password reset** email with a short-lived link.
- **Quota warning** email when usage reaches the warning level, sent on a background thread so it never delays the request.

If SMTP is not configured, flows degrade gracefully and surface the problem to the admin instead of failing silently.

### 6.10 User Profiles

Profile data is split by ownership, enforced with whitelists:

| Who edits | Fields |
|---|---|
| **Analyst (self)** | Phone, address, city/state, PIN, country, skills, experience, education, college/university |
| **Admin (organisation)** | First/last name, employee ID, designation, department, team, manager, employment type, date of joining, work location |

- Anything outside the whitelist is silently ignored, so a user cannot escalate by posting extra fields.
- Values are trimmed and length-limited; phone numbers are format-validated.
- Profile columns are generated from the whitelist at startup, so adding a field requires changing one configuration set.
- The password hash is never returned from profile endpoints.

### 6.11 AI Governance

Controls cost and misuse without blocking legitimate work.

- **Daily per-user quota** (configurable), reset on the organisation's local midnight (time zone aware).
- **Atomic enforcement.** Quota is checked and consumed inside a single immediate-lock database transaction, so concurrent requests cannot overspend the limit.
- **Request lifecycle tracking.** Each AI call creates a usage record that moves from *pending* to *ok* or *failed*.
  - **Failed calls do not count** against the user's quota.
  - Records stuck in *pending* (for example after a crash) are automatically expired to *failed*.
- **Cache-first design.** Cached results (such as an existing executive story) never consume quota.
- **Admin kill-switch.** An admin can disable or enable AI for any individual user; the user is notified.
- **Proactive warning.** At the warning threshold the user receives an in-app notification and an email. At the limit, AI features lock for the rest of the day.
- **Status lights** in the admin console: *active*, *warning*, *locked*.
- **Usage analytics for admins:** filterable by today, week, month, custom range or lifetime, and by employee, with summaries and detailed logs.
- **Exports** to CSV or multi-sheet Excel, with descriptive, date-stamped filenames.
- **User-side transparency:** each analyst sees their own quota, usage today, usage trend (week, month, year) and a recent activity log.
- **Rate limits** on every AI endpoint add a second layer of protection against bursts.

### 6.12 Storage Governance

- **Per-user view:** used space against the quota, with percentage.
- **Accurate accounting:** upload size reflects the original file, any cleaned version, and SentimentIQ's cached stores.
- **Admin dashboard:**
  - Total files and total size.
  - Per-employee contribution: file count, size, share of total, department, oldest file, stale count.
  - Largest files first.
  - **Stale-file detection** with a configurable age threshold.
- **Clean-up actions:** purge a single dataset, purge everything belonging to an employee, or purge all stale datasets in one click. Purges delete files, caches and records together.
- User deletion by an admin removes the user's datasets and files, and the admin cannot delete their own account.

### 6.13 Developer CLI

`dev_cli.py` is an operations tool for developers and system owners (not exposed through the web app):

- Create an analyst with the same secure activation flow as the web app (token, email, manual-link fallback).
- List users, update email/phone, reset a password (hidden input), or delete a user with an explicit typed confirmation.
- Deleting a user also removes all of their data files.

---

## 7. Security Model

- **Ownership checks on every dataset route.** A single dependency verifies the dataset exists and belongs to the caller before any handler runs, so authorisation cannot be forgotten on new routes.
- **Role separation** with dedicated admin dependencies; whitelist-based profile editing.
- **Passwords** hashed with bcrypt; reset and setup tokens are random, single-purpose and time-limited.
- **Cookies** are HttpOnly, Secure and SameSite=Strict.
- **Security headers:** nosniff, frame denial, no referrer, and a restrictive content-security policy.
- **Rate limiting** on login, password flows and every AI endpoint.
- **Upload safety:** size limit enforced while streaming, extension allow-list, sanitised filenames.
- **Input safety:** whitelisted aggregation functions, validated date granularities, regex-escaped keyword search, HTML-escaped email content and token pages.
- **LLM data minimisation:** schema-only prompts for NL queries, aggregated profiles for stories, PII-masked samples for VoC.
- **Bounded payloads** for saved sessions to prevent storage abuse.
- **Request logging** with timestamps and latency.

---

## 8. Setup and Configuration

### Install

```bash
python -m venv venv
source venv/bin/activate
pip install -r requirements.txt
```

The first start downloads the sentence-embedding model and NLTK resources.

### Environment variables (`.env`)

| Variable | Purpose |
|---|---|
| `NEXORA_SECRET_KEY` | JWT signing key. **Must be set to a long random value in production.** |
| `TOKEN_EXPIRE_HOURS` | Session lifetime |
| `APP_BASE_URL` | Public URL used inside activation/reset links |
| `EMAIL_SENDER`, `EMAIL_PASSWORD` | SMTP credentials (use an app password) |
| `IT_SUPPORT_EMAIL` | Support contact shown to users |
| `GROQ_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `GITHUB_TOKEN` | LLM providers. Any subset works; missing keys are skipped |
| `DAILY_AI_LIMIT` | AI queries per user per day |
| `TEMP_STORAGE_QUOTA_GB` | Per-user storage quota shown in the UI |
| `MAX_FILE_SIZE_MB` | Upload limit |
| `MAX_SCATTER_POINTS`, `MAX_CHART_BUCKETS` | Chart payload limits |
| `TEMP_DIR` | Where Parquet files and caches are stored |

### Run

```bash
uvicorn main:app --host 0.0.0.0 --port 8000
```

Serve behind HTTPS (the session cookie is `Secure`). Static assets are served from `/static` and the SPA shell from `/`.

### Create the first users

```bash
python dev_cli.py
```

---

## 9. API Map

| Group | Endpoints (prefix `/api` unless noted) |
|---|---|
| **Auth / account** | `POST /login`, `POST /logout`, `GET /me`, `GET·PUT /profile`, `POST /forgot-password`, `POST /set-password`, `POST /change-password` |
| **Usage and alerts** | `GET /my-usage`, `/my-usage/trend`, `/my-usage/activity`, `GET /notifications`, `POST /notifications/mark-read` |
| **Datasets** | `POST /upload`, `GET /my-uploads`, `GET /storage`, `POST /rename`, `POST /purge` |
| **Profiler** | `GET /uploads/{id}/profile`, `/duplicates`, `/column-values/{col}`, `/numeric-bin-values`, `POST /uploads/{id}/save-session`, `/discard`, `/export-comprehensive-pdf` |
| **Workspace** | `POST /groupby`, `/scatter`, `/workspace/boxplot`, `/workspace/crosstab`, `/uploads/{id}/heatmap`, `/drilldown`, `GET·POST /uploads/{id}/workspace`, `/save-workspace` |
| **Data processing** | `POST /data-processing/preview`, `/apply`, `/save`, `GET /data-processing/{id}/pipeline` |
| **Orion** | `GET /uploads/{id}/orion-init`, `POST /uploads/{id}/save-orion`, `POST /ai/story`, `POST /ai/nl-query` |
| **SentimentIQ** | `GET /uploads/{id}/sentiment-init`, `POST /sentiment-iq/insights`, `POST /sentiment-iq/orion-advice`, `POST /uploads/{id}/save-sentiment` |
| **Notes** | `POST /insight`, `GET /insight/{id}`, `GET /insights/all`, `PUT·DELETE /insight/{insight_id}` |
| **Sharing** | `POST /share`, `GET /my-shares`, `DELETE /share/{shared_id}` |
| **Admin** | `POST /admin/create-user`, `GET /admin/users`, `DELETE /admin/user/{u}`, `PUT /admin/user/{u}/org-profile`, `POST /admin/toggle-ai/{u}`, `GET /admin/usage-analytics`, `GET /admin/usage-export`, `GET /admin/storage-governance`, `POST /admin/storage/purge` |

---

## 10. Design Principles

1. **Compute locally, call LLMs sparingly.** AI is an explicit, metered, user-triggered step on top of a fully useful local analysis.
2. **Cache by content, not by identity.** Results survive row reordering, re-uploads, unrelated edits and shared copies.
3. **Invalidate surgically.** When data changes, remove only what is provably stale.
4. **Features are independent.** Each has its own session and discard; nothing is lost across features by accident.
5. **Never mutate the original.** Processing creates versions; sharing is copy-on-write.
6. **Fail soft, say why.** Skipped pipeline steps, fallback LLMs, unconfigured SMTP and refused charts all report a reason rather than breaking.
7. **Govern by default.** Quotas, kill-switches, warnings, storage visibility and purge tools are part of the product, not an afterthought.
8. **Least privilege.** Ownership checks, role dependencies and whitelisted fields keep every action within its owner's boundary.

---

## License

Copyright (C) 2026 Jai Verma.

This project is licensed under the **GNU Affero General Public License v3.0 (AGPL-3.0)** — see the [LICENSE](LICENSE) file for details.
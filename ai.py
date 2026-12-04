import json
import time
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeoutError
import requests
from dotenv import load_dotenv
from groq import Groq
from google import genai
from google.genai import types
from sentence_transformers import SentenceTransformer
import config

load_dotenv()

_embedding_model = SentenceTransformer('paraphrase-multilingual-MiniLM-L12-v2')
_embedding_model.max_seq_length = 128
_executor = ThreadPoolExecutor(max_workers=8)


def _run_with_timeout(func, *args, **kwargs):
    """Universal safety net: prevents slow/hanging SDK calls from stalling fallback chains."""
    future = _executor.submit(func, *args, **kwargs)
    try:
        return future.result(timeout=config.CALL_TIMEOUT_SECONDS)
    except FutureTimeoutError:
        future.cancel()
        raise TimeoutError(f"Call exceeded {config.CALL_TIMEOUT_SECONDS}s timeout")


def _strip_json_markdown(text: str) -> str:
    text = (text or "").strip()
    if text.startswith("```json"):
        text = text[7:].rsplit("```", 1)[0].strip()
    elif text.startswith("```"):
        text = text[3:].rsplit("```", 1)[0].strip()
    return text


# =========================================================
# INTERNAL API CALLERS
# =========================================================

def _call_groq(prompt: str, model: str, max_tokens: int) -> str:
    client = Groq(api_key=config.GROQ_API_KEY)
    kwargs = {
        "messages": [{"role": "user", "content": prompt}],
        "model": model,
        "temperature": 0.1,
        "max_tokens": max_tokens,
        "response_format": {"type": "json_object"},
    }
    if "gpt-oss" in model.lower():
        kwargs["reasoning_effort"] = "low"

    response = client.chat.completions.create(**kwargs)
    text = response.choices[0].message.content
    if not text or not text.strip():
        raise ValueError("Empty content returned by Groq")
    return _strip_json_markdown(text)


def _call_gemini(prompt: str, model: str, max_tokens: int) -> str:
    client = genai.Client(api_key=config.GEMINI_API_KEY)
    response = client.models.generate_content(
        model=model,
        contents=prompt + "\n\nCRITICAL: Return ONLY valid JSON.",
        config=types.GenerateContentConfig(
            temperature=0.1,
            max_output_tokens=max_tokens,
            response_mime_type="application/json",
            automatic_function_calling=types.AutomaticFunctionCallingConfig(disable=True),
        ),
    )
    if not response.text or not response.text.strip():
        raise ValueError("Empty content returned by Gemini")
    return _strip_json_markdown(response.text)


def _call_openai_compat(url: str, api_key: str, model: str, prompt: str, max_tokens: int, provider_name: str) -> str:
    payload = {
        "model": model,
        "messages": [{"role": "user", "content": prompt + "\n\nReturn ONLY valid JSON."}],
        "temperature": 0.1,
        "max_tokens": max_tokens,}

    # Prevent reasoning models from burning entire token budget on internal <think> tokens
    low_m = model.lower()
    if "reasoning" in low_m or "nemotron-3.5-lightning" in low_m:
        payload["max_tokens"] = max(max_tokens, 2500)
        payload["reasoning"] = {"effort": "low", "exclude": True}

    response = requests.post(
        url=url,
        headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
        json=payload,
        timeout=config.CALL_TIMEOUT_SECONDS, )
    
    response.raise_for_status()
    data = response.json()
    choices = data.get("choices")
    if not choices:
        raise ValueError(f"{provider_name} ({model}) returned no choices: {str(data)[:120]}")
    text = choices[0]["message"].get("content")
    if not text or not text.strip():
        raise ValueError(f"{provider_name} ({model}) returned empty content.")
    return _strip_json_markdown(text)

def _call_openrouter(prompt: str, model: str, max_tokens: int) -> str:
    return _call_openai_compat(
        "https://openrouter.ai/api/v1/chat/completions",
        config.OPENROUTER_API_KEY,
        model,
        prompt,
        max_tokens,
        "OpenRouter",)

def _call_github(prompt: str, max_tokens: int) -> str:
    return _call_openai_compat(
        "https://models.github.ai/inference/chat/completions",
        config.GITHUB_TOKEN,
        config.GITHUB_MODEL,
        prompt,
        max_tokens,
        "GitHub",)

# =========================================================
# ROUTING ENGINES WITH TERMINAL TELEMETRY
# =========================================================

def _execute_fallback_chain(prompt: str, max_tokens: int, provider_chain: list, task_name: str) -> dict:
    overall_start = time.time()
    attempt = 0

    for p in provider_chain:
        if not p.get("key"):
            continue

        models = p.get("models") or [config.GITHUB_MODEL]
        for model in models:
            attempt += 1
            step_start = time.time()
            tier_tag = "PRIMARY" if attempt == 1 else f"FALLBACK #{attempt - 1}"
            try:
                if p["name"] == "GitHub":
                    raw = _run_with_timeout(p["func"], prompt, max_tokens)
                else:
                    raw = _run_with_timeout(p["func"], prompt, model, max_tokens)

                result = json.loads(raw)
                step_sec = round(time.time() - step_start, 2)
                total_sec = round(time.time() - overall_start, 2)
                print(f"[Orion | {task_name}] [{tier_tag}] {p['name']} ({model}) -> SUCCESS ({step_sec}s | Total: {total_sec}s)")

                result["_orion_meta"] = {
                    "engine": f"{p['name']} ({model})",
                    "tier": tier_tag,
                    "time_sec": total_sec,}
                return result
            except Exception as e:
                step_sec = round(time.time() - step_start, 2)
                err_msg = str(e).replace("\n", " ")[:120]
                print(f"[Orion | {task_name}] [{tier_tag}] {p['name']} ({model}) -> FAILED ({step_sec}s): {err_msg} | Routing to fallback...")
    raise Exception(f"[Orion | {task_name}] All providers in the fallback chain failed.")


def _fast_nl_engine(prompt: str, max_tokens: int = 350) -> dict:
    """Low-to-High: Ultra-fast schema routing for Orion AI Analyst."""
    chain = [
        {"name": "Groq", "key": config.GROQ_API_KEY, "models": config.GROQ_NL_MODELS, "func": _call_groq},
        {"name": "OpenRouter", "key": config.OPENROUTER_API_KEY, "models": config.OPENROUTER_NL_MODELS, "func": _call_openrouter},
        {"name": "Gemini", "key": config.GEMINI_API_KEY, "models": config.GEMINI_FAST_MODELS, "func": _call_gemini},
        {"name": "GitHub", "key": config.GITHUB_TOKEN, "models": None, "func": _call_github}, ]
    return _execute_fallback_chain(prompt, max_tokens, chain, task_name="orion_nl_query")

def _fast_voc_engine(prompt: str, max_tokens: int = 1200) -> dict:
    """High-to-Low: Stronger review comprehension for SentimentIQ VoC naming."""
    chain = [
        {"name": "Groq", "key": config.GROQ_API_KEY, "models": config.GROQ_VOC_MODELS, "func": _call_groq},
        {"name": "OpenRouter", "key": config.OPENROUTER_API_KEY, "models": config.OPENROUTER_VOC_MODELS, "func": _call_openrouter},
        {"name": "Gemini", "key": config.GEMINI_API_KEY, "models": config.GEMINI_FAST_MODELS, "func": _call_gemini},
        {"name": "GitHub", "key": config.GITHUB_TOKEN, "models": None, "func": _call_github},]
    return _execute_fallback_chain(prompt, max_tokens, chain, task_name="sentiment_iq")

def _deep_engine(prompt: str, max_tokens: int = 1500) -> dict:
    """Deep Engine: Executive dataset narrative & quality grading."""
    chain = [
        {"name": "Gemini", "key": config.GEMINI_API_KEY, "models": config.GEMINI_DEEP_MODELS, "func": _call_gemini},
        {"name": "OpenRouter", "key": config.OPENROUTER_API_KEY, "models": config.OPENROUTER_DEEP_MODELS, "func": _call_openrouter},
        {"name": "Groq", "key": config.GROQ_API_KEY, "models": config.GROQ_DEEP_MODELS, "func": _call_groq},
        {"name": "GitHub", "key": config.GITHUB_TOKEN, "models": None, "func": _call_github},]
    return _execute_fallback_chain(prompt, max_tokens, chain, task_name="orion_story")

# =========================================================
# BUSINESS LOGIC
# =========================================================

def generate_dataset_narrative(stats: dict, columns_profile: dict) -> str:
    prompt = f"""
    You are Orion, an elite enterprise data analyst.
    Analyze the following dataset statistics and column profiles.

    Dataset Stats:
    {json.dumps(stats)}

    Columns:
    {json.dumps(columns_profile)}

    Generate a highly professional executive summary.
    Return the output STRICTLY as a JSON object with this exact structure:
    {{
        "grade": "A single letter grade (A, B, C, D, or F) representing data quality based on missing/duplicate values.",
        "summary": "A 3-paragraph executive summary detailing key trends, potential anomalies, and data health."
    }}
    Do NOT include any markdown or text outside this JSON.
    """
    result = _deep_engine(prompt, max_tokens=1500)
    return json.dumps(result)


def nl_to_groupby_config(user_query: str, columns_profile: dict) -> dict:
    schema_info = {col: info["column_type"] for col, info in columns_profile.items()}

    prompt = f"""
    You are Orion, an intelligent data routing engine.
    Convert the user's natural language query into a structured Pandas GroupBy configuration.

    Available Columns & Types:
    {json.dumps(schema_info)}

    User Query: "{user_query}"

    Return the output STRICTLY as a JSON object matching this schema:
    {{
        "group_col": "The exact column name to group by",
        "agg_col": "The exact column name to aggregate (or empty string if agg_func is count)",
        "agg_func": "One of: mean, sum, count, median, min, max",
        "chart_type": "One of: bar, line, pie (use line for datetime trends, pie only if <= 8 categories, otherwise bar)",
        "sort_order": "One of: asc, desc"
    }}
    If the user's query implies counting categories (e.g., "how many restaurants"), use 'count' and use the same column for group_col and agg_col if necessary.
    Do NOT include any markdown or text outside this JSON.
    """
    return _fast_nl_engine(prompt, max_tokens=350)


def generate_nlp_insights(sentiment_type: str, cluster_data: list) -> dict:
    prompt = f"""
    You are an elite Voice-of-Customer (VoC) analytics engine.
    Analyze the following data representing semantic clusters of '{sentiment_type}' feedback:
    {json.dumps(cluster_data)}

    STRICT DIRECTIVES:
    1. Base your insights strictly on the provided representative reviews.
    2. Keep titles crisp (3-5 words) and highly specific (e.g., 'Open Box Delivery Scams' instead of 'Packaging Issues').
    3. Use the exact sizes/percentages provided. Do not recalculate.

    Return output STRICTLY as a JSON object matching this schema:
    {{
        "clusters": [
            {{
                "cluster_id": "ID from input",
                "title": "Crisp, specific title",
                "insight": "One sentence explaining the core issue based on the reviews"
            }}
        ],
        "executive_summary": "Overall summary contextualizing the primary drivers.",
        "actionable_advice": "A precise, practical recommendation."
    }}
    """
    return _fast_voc_engine(prompt, max_tokens=1200)
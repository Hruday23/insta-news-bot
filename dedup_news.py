import hashlib
import json
import re
from datetime import datetime, timedelta, timezone
from difflib import SequenceMatcher
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

STOPWORDS = {
    "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "has",
    "have", "he", "in", "into", "is", "it", "its", "of", "on", "or", "she",
    "that", "the", "their", "them", "they", "this", "to", "was", "were",
    "will", "with", "after", "amid", "over", "new", "latest", "update",
    "updates", "news", "report", "reports", "says", "said", "today", "week",
    "days", "ago", "breaking", "exclusive", "live",
}


def _now_utc() -> datetime:
    return datetime.now(timezone.utc)


def canonicalize_url(url: str | None) -> str:
    if not url:
        return ""
    try:
        parsed = urlparse(url.strip())
        scheme = "https" if parsed.scheme in ("http", "https", "") else parsed.scheme
        netloc = parsed.netloc.lower().removeprefix("www.")
        path = re.sub(r"/+$", "", parsed.path.lower())
        filtered_qs = [
            (k, v)
            for k, v in parse_qsl(parsed.query, keep_blank_values=False)
            if not k.lower().startswith(("utm_", "fbclid", "gclid", "igshid", "ref", "source"))
        ]
        query = urlencode(sorted(filtered_qs))
        return urlunparse((scheme, netloc, path, "", query, ""))
    except Exception:
        return url.strip().lower()


def normalize_headline(text: str) -> str:
    cleaned = text.lower()
    cleaned = re.sub(r"https?://\S+", " ", cleaned)
    cleaned = re.sub(r"[^a-z0-9\s]+", " ", cleaned)
    tokens = [t for t in cleaned.split() if t and t not in STOPWORDS and len(t) > 1]
    return " ".join(tokens)


def headline_fingerprint(text: str) -> str:
    norm = normalize_headline(text)
    sorted_key = " ".join(sorted(set(norm.split())))
    return hashlib.sha256(sorted_key.encode("utf-8")).hexdigest()[:16]


def _token_set(text: str) -> set[str]:
    return set(normalize_headline(text).split())


def _jaccard(a: set[str], b: set[str]) -> float:
    if not a or not b:
        return 0.0
    return len(a & b) / len(a | b)


def load_history(history_file: Path, retention_days: int = 21) -> list[dict]:
    if not history_file.exists():
        return []
    try:
        raw = json.loads(history_file.read_text(encoding="utf-8-sig"))
        if not isinstance(raw, list):
            return []
    except Exception:
        return []

    cutoff = _now_utc() - timedelta(days=retention_days)
    kept: list[dict] = []
    for item in raw:
        posted_str = item.get("posted_at")
        if posted_str:
            try:
                dt = datetime.fromisoformat(posted_str.replace("Z", "+00:00"))
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=timezone.utc)
                if dt < cutoff:
                    continue
            except Exception:
                pass
        kept.append(item)
    return kept


def save_history(history_file: Path, items: list[dict], max_entries: int = 1000) -> None:
    trimmed = items[-max_entries:]
    tmp = history_file.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(trimmed, indent=2, ensure_ascii=False), encoding="utf-8")
    tmp.replace(history_file)


def is_duplicate_news(
    title: str,
    url: str | None = None,
    summary: str = "",
    history_file: Path = Path("posted_news_history.json"),
    retention_days: int = 21,
    jaccard_threshold: float = 0.62,
    seq_threshold: float = 0.78,
    same_topic_cooldown_hours: int = 72,
) -> tuple[bool, str]:
    history = load_history(history_file, retention_days=retention_days)
    canon_url = canonicalize_url(url)
    norm_title = normalize_headline(title)
    fp = headline_fingerprint(title)
    title_tokens = _token_set(title)
    now = _now_utc()

    for entry in history:
        if canon_url and entry.get("canonical_url") == canon_url:
            return True, f"exact canonical URL match ({canon_url})"

        if fp and entry.get("fingerprint") == fp:
            return True, f"headline fingerprint match ({fp})"

        prev_norm = entry.get("norm_title", "")
        if norm_title and prev_norm and norm_title == prev_norm:
            return True, "exact normalized headline match"

        seq_ratio = SequenceMatcher(None, norm_title, prev_norm).ratio() if (norm_title and prev_norm) else 0.0
        if seq_ratio >= seq_threshold:
            return True, f"high headline similarity ({seq_ratio:.2f} >= {seq_threshold})"

        prev_tokens = set(entry.get("tokens", []))
        jacc = _jaccard(title_tokens, prev_tokens)
        if jacc >= jaccard_threshold:
            return True, f"high token overlap ({jacc:.2f} >= {jaccard_threshold})"

        shared = title_tokens & prev_tokens
        if len(shared) >= 3 and jacc >= 0.45 and entry.get("posted_at"):
            try:
                posted_dt = datetime.fromisoformat(entry["posted_at"].replace("Z", "+00:00"))
                if posted_dt.tzinfo is None:
                    posted_dt = posted_dt.replace(tzinfo=timezone.utc)
                hours_ago = (now - posted_dt).total_seconds() / 3600.0
                if hours_ago < same_topic_cooldown_hours:
                    return True, f"topic cooldown active ({hours_ago:.1f}h < {same_topic_cooldown_hours}h; shared={sorted(shared)})"
            except Exception:
                pass

    return False, "unique"


def record_posted_news(
    title: str,
    url: str | None = None,
    summary: str = "",
    history_file: Path = Path("posted_news_history.json"),
    retention_days: int = 21,
) -> None:
    history = load_history(history_file, retention_days=retention_days)
    history.append(
        {
            "title": title,
            "canonical_url": canonicalize_url(url),
            "norm_title": normalize_headline(title),
            "fingerprint": headline_fingerprint(title),
            "tokens": sorted(_token_set(f"{title} {summary[:160]}")),
            "posted_at": _now_utc().isoformat(),
        }
    )
    save_history(history_file, history)
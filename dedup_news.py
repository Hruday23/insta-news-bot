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

TRACKING_PREFIXES = ("utm_", "fbclid", "gclid", "igshid", "ref", "source", "oc")


def _now_utc() -> datetime:
    return datetime.now(timezone.utc)


def _parse_iso(ts: str | None) -> datetime | None:
    if not ts:
        return None
    try:
        dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
        return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)
    except Exception:
        return None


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
            if not k.lower().startswith(TRACKING_PREFIXES)
        ]
        query = urlencode(sorted(filtered_qs))
        return urlunparse((scheme, netloc, path, "", query, ""))
    except Exception:
        return url.strip().lower()


def strip_publisher_suffix(title: str) -> str:
    return re.sub(r"\s+[-|–—]\s+[^-|–—]{2,40}$", "", title.strip())


def normalize_headline(text: str) -> str:
    cleaned = strip_publisher_suffix(text).lower()
    cleaned = re.sub(r"https?://\S+", " ", cleaned)
    cleaned = re.sub(r"[^\w\s]+", " ", cleaned)
    tokens = [t for t in cleaned.split() if t and t not in STOPWORDS and len(t) > 1]
    return " ".join(tokens)


def headline_fingerprint(text: str) -> str:
    norm = normalize_headline(text)
    if not norm:
        return ""
    sorted_key = " ".join(sorted(set(norm.split())))
    return hashlib.sha256(sorted_key.encode("utf-8")).hexdigest()[:16]


def _token_set(text: str) -> set[str]:
    norm = normalize_headline(text)
    return set(norm.split()) if norm else set()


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
        dt = _parse_iso(item.get("posted_at"))
        if dt and dt < cutoff:
            continue
        kept.append(item)
    return kept


def save_history(history_file: Path, items: list[dict], max_entries: int = 1000) -> None:
    trimmed = items[-max_entries:]
    tmp = Path(f"{history_file}.tmp")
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
    history_cache: list[dict] | None = None,
) -> tuple[bool, str]:
    history = history_cache if history_cache is not None else load_history(history_file, retention_days=retention_days)
    canon_url = canonicalize_url(url)
    norm_title = normalize_headline(title)
    fp = headline_fingerprint(title)

    title_tokens = _token_set(title)
    combined_tokens = _token_set(f"{title} {summary[:160]}")
    now = _now_utc()

    for entry in history:
        if canon_url and entry.get("canonical_url") == canon_url:
            return True, f"exact canonical URL match ({canon_url})"

        if fp and entry.get("fingerprint") == fp:
            return True, f"headline fingerprint match ({fp})"

        prev_norm = entry.get("norm_title", "")
        if norm_title and prev_norm and norm_title == prev_norm:
            return True, "exact normalized headline match"

        if norm_title and prev_norm:
            seq_ratio = SequenceMatcher(None, norm_title, prev_norm).ratio()
            if seq_ratio >= seq_threshold:
                return True, f"high headline similarity ({seq_ratio:.2f} >= {seq_threshold})"

        prev_title_tokens = set(entry.get("title_tokens") or entry.get("tokens", []))
        prev_combined_tokens = set(entry.get("tokens", []))

        jacc = max(
            _jaccard(title_tokens, prev_title_tokens),
            _jaccard(combined_tokens, prev_combined_tokens),
        )
        if jacc >= jaccard_threshold:
            return True, f"high token overlap ({jacc:.2f} >= {jaccard_threshold})"

        shared = title_tokens & prev_title_tokens
        if len(shared) >= 3 and jacc >= 0.45:
            posted_dt = _parse_iso(entry.get("posted_at"))
            if posted_dt:
                hours_ago = (now - posted_dt).total_seconds() / 3600.0
                if hours_ago < same_topic_cooldown_hours:
                    return True, f"topic cooldown active ({hours_ago:.1f}h < {same_topic_cooldown_hours}h; shared={sorted(shared)})"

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
            "title_tokens": sorted(_token_set(title)),
            "tokens": sorted(_token_set(f"{title} {summary[:160]}")),
            "posted_at": _now_utc().isoformat(),
        }
    )
    save_history(history_file, history)
import base64
import json
import os
import re
import time
import unicodedata
import uuid
from datetime import datetime, timezone

SLUG_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")


def uuid7() -> str:
    """UUIDv7: 48 bits de milisegundos Unix + versión 7 + variante + bits aleatorios."""
    ms = int(time.time() * 1000) & ((1 << 48) - 1)
    rnd = int.from_bytes(os.urandom(10), "big")
    rand_a = (rnd >> 62) & 0xFFF
    rand_b = rnd & ((1 << 62) - 1)
    value = (ms << 80) | (0x7 << 76) | (rand_a << 64) | (0b10 << 62) | rand_b
    return str(uuid.UUID(int=value))


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def slugify(title: str) -> str:
    texto = unicodedata.normalize("NFKD", title).encode("ascii", "ignore").decode()
    slug = re.sub(r"[^a-z0-9]+", "-", texto.lower()).strip("-")
    return slug[:80].strip("-")


def valid_slug(slug: str) -> bool:
    return 3 <= len(slug) <= 80 and bool(SLUG_RE.match(slug))


def encode_cursor(display_date: str, article_id: str) -> str:
    raw = json.dumps({"d": display_date, "i": article_id}).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def decode_cursor(cursor: str) -> tuple[str, str]:
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        data = json.loads(base64.urlsafe_b64decode(padded.encode()))
        return str(data["d"]), str(data["i"])
    except Exception as exc:  # cursor manipulado o corrupto
        raise ValueError("cursor inválido") from exc

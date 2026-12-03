"""Piezas compartidas por los módulos del CMS (blog y landing)."""
import json
import sqlite3
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import BackgroundTasks, HTTPException, Response

from .core import pipeline
from .utils import now_iso

IDEMPOTENCY_TTL = timedelta(hours=24)


def get_or_404(conn: sqlite3.Connection, table: str, id_col: str, value: str, label: str) -> sqlite3.Row:
    row = conn.execute(f"SELECT * FROM {table} WHERE {id_col} = ?", (value,)).fetchone()  # table/id_col son constantes internas
    if row is None:
        raise HTTPException(status_code=404, detail=f"{label} no encontrado")
    return row


def idem_get(conn: sqlite3.Connection, key: Optional[str], scope: str):
    if not key:
        return None
    corte = (datetime.now(timezone.utc) - IDEMPOTENCY_TTL).strftime("%Y-%m-%dT%H:%M:%SZ")
    conn.execute("DELETE FROM idempotency_keys WHERE created_at < ?", (corte,))
    row = conn.execute(
        "SELECT status_code, body FROM idempotency_keys WHERE key = ? AND scope = ?", (key, scope)
    ).fetchone()
    return (row["status_code"], json.loads(row["body"])) if row else None


def idem_save(conn: sqlite3.Connection, key: Optional[str], scope: str, status_code: int, body: dict) -> None:
    if key:
        conn.execute(
            "INSERT OR REPLACE INTO idempotency_keys (key, scope, status_code, body, created_at) VALUES (?,?,?,?,?)",
            (key, scope, status_code, json.dumps(body), now_iso()),
        )


def recompile_or_202(conn: sqlite3.Connection, response: Response, background: BackgroundTasks,
                     scope: str = "blog", site_id: Optional[str] = None) -> bool:
    """Avisa al pipeline; si tarda o falla responde 202 y reintenta en segundo plano."""
    resultado = pipeline.recompile(conn, scope, site_id)
    if resultado == "pending":
        response.status_code = 202
        background.add_task(pipeline.retry_recompile, scope, site_id)
        return True
    return resultado == "done"

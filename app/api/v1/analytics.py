"""Módulo de métricas: recogida de eventos y agregados para el panel.

El CMS no sirve los sitios, así que las métricas llegan desde un pequeño script
(`/track/analytics.js`) que se incluye en el blog y en la landing. El script envía
lotes de eventos a `POST /api/v1/analytics/collect`; el panel consulta los agregados
en `GET /api/v1/analytics/overview` y `GET /api/v1/analytics/realtime`.

Privacidad: no se guardan direcciones IP ni el user-agent completo. El visitante y la
sesión se identifican con identificadores aleatorios que genera el navegador; del
user-agent solo se derivan dispositivo, navegador y sistema operativo.
"""
import csv
import io
import re
import sqlite3
from datetime import date, datetime, timedelta, timezone
from typing import Literal, Optional
from urllib.parse import urlparse

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from ...db import get_db
from ...utils import now_iso, uuid7

router = APIRouter(prefix="/api/v1/analytics", tags=["Métricas"])

SITES = ("blog", "landing")
EVENT_TYPES = ("pageview", "impression", "content_view", "click", "heartbeat")
ID_RE = re.compile(r"^[A-Za-z0-9_.:-]{8,120}$")
DAY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


# ------------------------------------------------------------------ modelos
class EventIn(BaseModel):
    id: Optional[str] = Field(default=None, max_length=64, description="Identificador del evento (para reintentos)")
    type: str = Field(min_length=3, max_length=40, description="pageview | impression | content_view | click | heartbeat")
    path: Optional[str] = Field(default=None, max_length=300)
    content_id: Optional[str] = Field(default=None, max_length=120)
    content_title: Optional[str] = Field(default=None, max_length=200)
    category: Optional[str] = Field(default=None, max_length=60)
    label: Optional[str] = Field(default=None, max_length=120)
    referrer: Optional[str] = Field(default=None, max_length=1000)
    duration_sec: float = Field(default=0, ge=0, le=1800)
    scroll_pct: int = Field(default=0, ge=0, le=100)
    session_id: Optional[str] = Field(default=None, max_length=64)
    day: Optional[str] = Field(default=None, max_length=10)


class CollectIn(BaseModel):
    site: Literal["blog", "landing"]
    visitor_id: str = Field(min_length=8, max_length=64)
    session_id: str = Field(min_length=8, max_length=64)
    events: list[EventIn] = Field(min_length=1, max_length=50)


class Totals(BaseModel):
    pageviews: int
    visitors: int
    sessions: int
    content_views: int
    impressions: int
    clicks: int
    time_sec: float
    avg_time_sec: float
    bounce_rate: float
    ctr: float


class DayPoint(BaseModel):
    day: str
    pageviews: int
    visitors: int
    views: int
    time_sec: float


class ContentRow(BaseModel):
    site: str
    content_id: str
    title: str
    category: Optional[str] = None
    views: int
    impressions: int
    clicks: int
    ctr: float
    time_sec: float
    avg_time_sec: float
    scroll_pct: int


class RealtimeItem(BaseModel):
    site: str
    content_id: str
    title: str
    views: int


class RealtimeOut(BaseModel):
    visitors: int
    sessions: int
    pageviews: int
    views: int
    minutes: int
    updated_at: str
    top: list[RealtimeItem]


class BreakdownRow(BaseModel):
    name: str
    value: int
    pct: float


class RangeOut(BaseModel):
    days: int
    from_day: str = Field(alias="from")
    to_day: str = Field(alias="to")

    model_config = {"populate_by_name": True}


class OverviewOut(BaseModel):
    site: str
    range: RangeOut
    totals: Totals
    previous: Totals
    timeseries: list[DayPoint]
    top_content: list[ContentRow]
    categories: list[BreakdownRow]
    pages: list[BreakdownRow]
    sources: list[BreakdownRow]
    devices: list[BreakdownRow]
    browsers: list[BreakdownRow]
    realtime: RealtimeOut


class ContentDetailOut(BaseModel):
    site: str
    range: RangeOut
    content: ContentRow
    timeseries: list[DayPoint]
    sources: list[BreakdownRow]
    devices: list[BreakdownRow]


# ------------------------------------------------------------------ user-agent y referrer
def _parse_user_agent(ua: str) -> tuple[str, str, str]:
    """Devuelve (dispositivo, navegador, sistema operativo) sin guardar el user-agent."""
    u = (ua or "").lower()
    if "ipad" in u or ("tablet" in u and "mobile" not in u):
        device = "Tablet"
    elif "mobi" in u or "iphone" in u or "android" in u:
        device = "Móvil"
    else:
        device = "Escritorio"

    if "edg/" in u or "edge/" in u:
        browser = "Edge"
    elif "opr/" in u or "opera" in u:
        browser = "Opera"
    elif "samsungbrowser" in u:
        browser = "Samsung Internet"
    elif "firefox/" in u or "fxios" in u:
        browser = "Firefox"
    elif "chrome/" in u or "crios" in u:
        browser = "Chrome"
    elif "safari/" in u:
        browser = "Safari"
    else:
        browser = "Otro"

    if "windows" in u:
        os_name = "Windows"
    elif "android" in u:
        os_name = "Android"
    elif "iphone" in u or "ipad" in u or "ios" in u:
        os_name = "iOS"
    elif "mac os" in u or "macintosh" in u:
        os_name = "macOS"
    elif "linux" in u:
        os_name = "Linux"
    else:
        os_name = "Otro"
    return device, browser, os_name


SEARCH_HOSTS = ("google.", "bing.", "duckduckgo.", "yahoo.", "yandex.", "ecosia.", "brave.", "qwant.")
SOCIAL_HOSTS = ("facebook.", "instagram.", "t.co", "twitter.", "x.com", "linkedin.", "tiktok.",
                "youtube.", "youtu.be", "whatsapp.", "reddit.", "pinterest.", "threads.")


def _source(referrer: str) -> str:
    if not referrer:
        return "Directo"
    try:
        host = (urlparse(referrer).hostname or "").lower()
    except ValueError:
        return "Otro"
    if not host or referrer.startswith("file:") or host in ("localhost", "127.0.0.1", "::1"):
        return "Interno"
    if any(h in host for h in SEARCH_HOSTS):
        return "Buscadores"
    if any(h in host for h in SOCIAL_HOSTS):
        return "Redes sociales"
    return "Sitios de referencia"


# ------------------------------------------------------------------ consultas
def _today() -> date:
    return datetime.now().date()


def _day_range(days: int) -> tuple[date, date]:
    end = _today()
    return end - timedelta(days=days - 1), end


def _where(site: str, start: date, end: date, content_id: Optional[str] = None) -> tuple[str, list]:
    clauses = ["day BETWEEN ? AND ?"]
    params: list = [start.isoformat(), end.isoformat()]
    if site in SITES:
        clauses.append("site = ?")
        params.append(site)
    if content_id:
        clauses.append("content_id = ?")
        params.append(content_id)
    return " AND ".join(clauses), params


def _round(value, digits: int = 1) -> float:
    return round(float(value or 0), digits)


def _ctr(views: int, impressions: int) -> float:
    """Vistas / impresiones, sin pasar de 100 % (una vista siempre trae su impresión)."""
    if not impressions:
        return 0
    return _round(min(100.0, views / impressions * 100))


def _totals(conn: sqlite3.Connection, where: str, params: list) -> dict:
    row = conn.execute(
        f"""
        SELECT
          COALESCE(SUM(CASE WHEN event_type = 'pageview'    THEN 1 ELSE 0 END), 0) AS pageviews,
          COALESCE(SUM(CASE WHEN event_type = 'content_view' THEN 1 ELSE 0 END), 0) AS content_views,
          COALESCE(SUM(CASE WHEN event_type = 'impression'  THEN 1 ELSE 0 END), 0) AS impressions,
          COALESCE(SUM(CASE WHEN event_type = 'click'       THEN 1 ELSE 0 END), 0) AS clicks,
          COALESCE(SUM(CASE WHEN event_type = 'heartbeat'   THEN duration_sec ELSE 0 END), 0) AS time_sec,
          COUNT(DISTINCT visitor_id) AS visitors,
          COUNT(DISTINCT session_id) AS sessions
        FROM analytics_events WHERE {where}
        """,
        params,
    ).fetchone()

    bounce = conn.execute(
        f"""
        SELECT
          COALESCE(SUM(CASE WHEN pv <= 1 AND engaged = 0 AND dur < 10 THEN 1 ELSE 0 END), 0) AS bounced,
          COUNT(*) AS total
        FROM (
          SELECT session_id,
                 SUM(CASE WHEN event_type = 'pageview' THEN 1 ELSE 0 END) AS pv,
                 SUM(CASE WHEN event_type IN ('content_view', 'click') THEN 1 ELSE 0 END) AS engaged,
                 SUM(CASE WHEN event_type = 'heartbeat' THEN duration_sec ELSE 0 END) AS dur
          FROM analytics_events WHERE {where}
          GROUP BY session_id
        )
        """,
        params,
    ).fetchone()

    sessions = row["sessions"] or 0
    impressions = row["impressions"] or 0
    content_views = row["content_views"] or 0
    return {
        "pageviews": row["pageviews"] or 0,
        "visitors": row["visitors"] or 0,
        "sessions": sessions,
        "content_views": content_views,
        "impressions": impressions,
        "clicks": row["clicks"] or 0,
        "time_sec": _round(row["time_sec"]),
        "avg_time_sec": _round((row["time_sec"] or 0) / sessions) if sessions else 0,
        "bounce_rate": _round((bounce["bounced"] or 0) / (bounce["total"] or 1) * 100),
        "ctr": _ctr(content_views, impressions),
    }


def _timeseries(conn: sqlite3.Connection, where: str, params: list, start: date, end: date) -> list[dict]:
    rows = conn.execute(
        f"""
        SELECT day,
               COALESCE(SUM(CASE WHEN event_type = 'pageview'     THEN 1 ELSE 0 END), 0) AS pageviews,
               COUNT(DISTINCT visitor_id) AS visitors,
               COALESCE(SUM(CASE WHEN event_type = 'content_view' THEN 1 ELSE 0 END), 0) AS views,
               COALESCE(SUM(CASE WHEN event_type = 'heartbeat'    THEN duration_sec ELSE 0 END), 0) AS time_sec
        FROM analytics_events WHERE {where}
        GROUP BY day ORDER BY day
        """,
        params,
    ).fetchall()
    by_day = {r["day"]: r for r in rows}
    out = []
    cursor = start
    while cursor <= end:
        key = cursor.isoformat()
        r = by_day.get(key)
        out.append({
            "day": key,
            "pageviews": (r["pageviews"] if r else 0),
            "visitors": (r["visitors"] if r else 0),
            "views": (r["views"] if r else 0),
            "time_sec": _round(r["time_sec"]) if r else 0,
        })
        cursor += timedelta(days=1)
    return out


def _breakdown(conn: sqlite3.Connection, column: str, where: str, params: list, total: int,
               event_type: str = "pageview", limit: int = 10) -> list[dict]:
    if column not in ("source", "device", "browser", "page", "category"):
        raise ValueError("columna no permitida")
    col = "path" if column == "page" else column
    rows = conn.execute(
        f"""
        SELECT {col} AS name, COUNT(*) AS value
        FROM analytics_events
        WHERE {where} AND event_type = ? AND {col} IS NOT NULL AND {col} <> ''
        GROUP BY {col} ORDER BY value DESC LIMIT ?
        """,
        params + [event_type, limit],
    ).fetchall()
    base = total or 1
    return [{"name": r["name"], "value": r["value"], "pct": _round(r["value"] / base * 100)} for r in rows]


def _top_content(conn: sqlite3.Connection, where: str, params: list, limit: int = 25) -> list[dict]:
    rows = conn.execute(
        f"""
        SELECT site, content_id,
               COALESCE(MAX(content_title), content_id) AS title,
               MAX(category) AS category,
               COALESCE(SUM(CASE WHEN event_type = 'impression'  THEN 1 ELSE 0 END), 0) AS impressions,
               COALESCE(SUM(CASE WHEN event_type = 'content_view' THEN 1 ELSE 0 END), 0) AS views,
               COALESCE(SUM(CASE WHEN event_type = 'click'       THEN 1 ELSE 0 END), 0) AS clicks,
               COALESCE(SUM(CASE WHEN event_type = 'heartbeat'   THEN duration_sec ELSE 0 END), 0) AS time_sec,
               COALESCE(MAX(scroll_pct), 0) AS scroll_pct
        FROM analytics_events
        WHERE {where} AND content_id IS NOT NULL AND content_id <> ''
        GROUP BY site, content_id
        ORDER BY views DESC, impressions DESC, time_sec DESC
        LIMIT ?
        """,
        params + [limit],
    ).fetchall()
    out = []
    for r in rows:
        views = r["views"] or 0
        impressions = r["impressions"] or 0
        out.append({
            "site": r["site"],
            "content_id": r["content_id"],
            "title": r["title"],
            "category": r["category"],
            "views": views,
            "impressions": impressions,
            "clicks": r["clicks"] or 0,
            "ctr": _ctr(views, impressions),
            "time_sec": _round(r["time_sec"]),
            "avg_time_sec": _round((r["time_sec"] or 0) / views) if views else 0,
            "scroll_pct": r["scroll_pct"] or 0,
        })
    return out


def _realtime(conn: sqlite3.Connection, site: str, minutes: int = 5) -> dict:
    cutoff = (datetime.now(timezone.utc) - timedelta(minutes=minutes)).strftime("%Y-%m-%dT%H:%M:%SZ")
    clause = "created_at >= ?"
    params: list = [cutoff]
    if site in SITES:
        clause += " AND site = ?"
        params.append(site)
    row = conn.execute(
        f"""
        SELECT COUNT(DISTINCT visitor_id) AS visitors,
               COUNT(DISTINCT session_id) AS sessions,
               COALESCE(SUM(CASE WHEN event_type = 'pageview'     THEN 1 ELSE 0 END), 0) AS pageviews,
               COALESCE(SUM(CASE WHEN event_type = 'content_view' THEN 1 ELSE 0 END), 0) AS views
        FROM analytics_events WHERE {clause}
        """,
        params,
    ).fetchone()
    top = conn.execute(
        f"""
        SELECT site, content_id, COALESCE(MAX(content_title), content_id) AS title, COUNT(*) AS views
        FROM analytics_events
        WHERE {clause} AND event_type = 'content_view' AND content_id IS NOT NULL AND content_id <> ''
        GROUP BY site, content_id ORDER BY views DESC LIMIT 5
        """,
        params,
    ).fetchall()
    return {
        "visitors": row["visitors"] or 0,
        "sessions": row["sessions"] or 0,
        "pageviews": row["pageviews"] or 0,
        "views": row["views"] or 0,
        "minutes": minutes,
        "updated_at": now_iso(),
        "top": [dict(r) for r in top],
    }


def _content_breakdown(conn: sqlite3.Connection, column: str, site: str, start: date, end: date,
                       content_id: str, views: int) -> list[dict]:
    where, params = _where(site, start, end, content_id)
    if column != "source":
        # El dispositivo/navegador viaja en cada evento: se agrupa el propio contenido.
        return _breakdown(conn, column, where, params, views or 1, "content_view")

    # La fuente de tráfico solo está en el pageview: se cruzan las sesiones que vieron el contenido.
    sessions = [r["session_id"] for r in conn.execute(
        f"SELECT DISTINCT session_id FROM analytics_events WHERE {where} AND event_type = 'content_view'",
        params,
    ).fetchall()]
    if not sessions:
        return []
    placeholders = ",".join("?" * len(sessions))
    extra = " AND site = ?" if site in SITES else ""
    args = sessions + ([site] if site in SITES else [])
    rows = conn.execute(
        f"""
        SELECT source AS name, COUNT(DISTINCT session_id) AS value
        FROM analytics_events
        WHERE event_type = 'pageview' AND session_id IN ({placeholders}){extra}
          AND source IS NOT NULL AND source <> ''
        GROUP BY source ORDER BY value DESC LIMIT 10
        """,
        args,
    ).fetchall()
    base = sum(r["value"] for r in rows) or 1
    return [{"name": r["name"], "value": r["value"], "pct": _round(r["value"] / base * 100)} for r in rows]


# ------------------------------------------------------------------ recogida
@router.post("/collect", status_code=204, summary="Recibir eventos del blog y la landing",
             description="Lo usa el script de seguimiento. Responde 204 para no frenar la página.")
def collect(data: CollectIn, request: Request, conn: sqlite3.Connection = Depends(get_db)):
    if not ID_RE.match(data.visitor_id) or not ID_RE.match(data.session_id):
        raise HTTPException(status_code=422, detail="Identificador de visitante o sesión no válido")

    ua = request.headers.get("user-agent", "")
    device, browser, os_name = _parse_user_agent(ua)
    header_referrer = request.headers.get("referer", "")
    created = now_iso()
    local_day = _today().isoformat()

    rows = []
    for ev in data.events:
        if ev.type not in EVENT_TYPES:
            continue  # tipos desconocidos se ignoran para no rechazar el lote completo
        session_id = ev.session_id or data.session_id
        if not ID_RE.match(session_id):
            continue
        event_id = ev.id if ev.id and ID_RE.match(ev.id) else uuid7()
        day = ev.day if ev.day and DAY_RE.match(ev.day) else local_day
        referrer = (ev.referrer if ev.referrer is not None else header_referrer)[:1000]
        rows.append((
            event_id,
            data.site,
            ev.type,
            (ev.path or "")[:300],
            (ev.content_id or "")[:120] or None,
            (ev.content_title or "")[:200] or None,
            (ev.category or "")[:60] or None,
            (ev.label or "")[:120] or None,
            referrer,
            _source(referrer),
            device,
            browser,
            os_name,
            float(ev.duration_sec),
            int(ev.scroll_pct),
            data.visitor_id,
            session_id,
            created,
            day,
        ))

    if rows:
        conn.executemany(
            """
            INSERT OR IGNORE INTO analytics_events
              (event_id, site, event_type, path, content_id, content_title, category, label,
               referrer, source, device, browser, os, duration_sec, scroll_pct,
               visitor_id, session_id, created_at, day)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            """,
            rows,
        )
        conn.commit()
    return Response(status_code=204)


# ------------------------------------------------------------------ panel
@router.get("/overview", response_model=OverviewOut, summary="Resumen de métricas")
def overview(
    site: Literal["all", "blog", "landing"] = Query(default="all"),
    days: int = Query(default=28, ge=1, le=365),
    conn: sqlite3.Connection = Depends(get_db),
):
    start, end = _day_range(days)
    prev_end = start - timedelta(days=1)
    prev_start = prev_end - timedelta(days=days - 1)

    where, params = _where(site, start, end)
    prev_where, prev_params = _where(site, prev_start, prev_end)

    totals = _totals(conn, where, params)
    previous = _totals(conn, prev_where, prev_params)
    series = _timeseries(conn, where, params, start, end)
    top = _top_content(conn, where, params)

    return {
        "site": site,
        "range": {"days": days, "from": start.isoformat(), "to": end.isoformat()},
        "totals": totals,
        "previous": previous,
        "timeseries": series,
        "top_content": top,
        "categories": _breakdown(conn, "category", where, params, totals["content_views"], "content_view"),
        "pages": _breakdown(conn, "page", where, params, totals["pageviews"]),
        "sources": _breakdown(conn, "source", where, params, totals["pageviews"]),
        "devices": _breakdown(conn, "device", where, params, totals["pageviews"]),
        "browsers": _breakdown(conn, "browser", where, params, totals["pageviews"]),
        "realtime": _realtime(conn, site),
    }


@router.get("/realtime", response_model=RealtimeOut, summary="Visitantes en tiempo real")
def realtime(
    site: Literal["all", "blog", "landing"] = Query(default="all"),
    minutes: int = Query(default=5, ge=1, le=60),
    conn: sqlite3.Connection = Depends(get_db),
):
    return _realtime(conn, site, minutes)


@router.get("/content/{content_id}", response_model=ContentDetailOut, summary="Métricas de un contenido")
def content_detail(
    content_id: str,
    site: Literal["all", "blog", "landing"] = Query(default="all"),
    days: int = Query(default=28, ge=1, le=365),
    conn: sqlite3.Connection = Depends(get_db),
):
    start, end = _day_range(days)
    where, params = _where(site, start, end, content_id)
    row = conn.execute(
        f"""
        SELECT site, content_id, COALESCE(MAX(content_title), content_id) AS title, MAX(category) AS category,
               COALESCE(SUM(CASE WHEN event_type = 'impression'  THEN 1 ELSE 0 END), 0) AS impressions,
               COALESCE(SUM(CASE WHEN event_type = 'content_view' THEN 1 ELSE 0 END), 0) AS views,
               COALESCE(SUM(CASE WHEN event_type = 'click'       THEN 1 ELSE 0 END), 0) AS clicks,
               COALESCE(SUM(CASE WHEN event_type = 'heartbeat'   THEN duration_sec ELSE 0 END), 0) AS time_sec,
               COALESCE(MAX(scroll_pct), 0) AS scroll_pct
        FROM analytics_events WHERE {where}
        GROUP BY site, content_id LIMIT 1
        """,
        params,
    ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Contenido sin métricas")
    views = row["views"] or 0
    impressions = row["impressions"] or 0
    content = {
        "site": row["site"],
        "content_id": row["content_id"],
        "title": row["title"],
        "category": row["category"],
        "views": views,
        "impressions": impressions,
        "clicks": row["clicks"] or 0,
        "ctr": _ctr(views, impressions),
        "time_sec": _round(row["time_sec"]),
        "avg_time_sec": _round((row["time_sec"] or 0) / views) if views else 0,
        "scroll_pct": row["scroll_pct"] or 0,
    }
    return {
        "site": site,
        "range": {"days": days, "from": start.isoformat(), "to": end.isoformat()},
        "content": content,
        "timeseries": _timeseries(conn, where, params, start, end),
        "sources": _content_breakdown(conn, "source", site, start, end, content_id, views),
        "devices": _content_breakdown(conn, "device", site, start, end, content_id, views),
    }


@router.get("/export.csv", summary="Exportar métricas diarias en CSV")
def export_csv(
    site: Literal["all", "blog", "landing"] = Query(default="all"),
    days: int = Query(default=28, ge=1, le=365),
    conn: sqlite3.Connection = Depends(get_db),
):
    start, end = _day_range(days)
    where, params = _where(site, start, end)
    rows = _timeseries(conn, where, params, start, end)
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(["fecha", "visitas", "visitantes_unicos", "tiempo_total_seg", "tiempo_medio_seg"])
    for r in rows:
        avg = round(r["time_sec"] / r["visitors"], 1) if r["visitors"] else 0
        writer.writerow([r["day"], r["pageviews"], r["visitors"], r["time_sec"], avg])
    buffer.seek(0)
    filename = f"metricas-{site}-{days}d.csv"
    return StreamingResponse(
        iter([buffer.getvalue()]),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )

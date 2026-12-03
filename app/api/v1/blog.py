"""Módulo del blog: gestión de artículos (endpoints 1 a 9 de la especificación)."""
import sqlite3
from typing import Optional

from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, Query, Response

from ...core import pipeline
from ...common import get_or_404, idem_get, idem_save, recompile_or_202
from ...db import get_db
from ...schemas.blog import (
    ArticleChange,
    ArticleCreated,
    ArticleDetail,
    ArticleIn,
    ArticleList,
    CategoryList,
    PublishResult,
    Snapshot,
    Status,
)
from ...utils import decode_cursor, encode_cursor, now_iso, slugify, uuid7, valid_slug

router = APIRouter(prefix="/api/v1")


def _article_or_404(conn: sqlite3.Connection, article_id: str) -> sqlite3.Row:
    return get_or_404(conn, "articles", "article_id", article_id, "Artículo")


def _slug_taken(conn: sqlite3.Connection, slug: str, except_id: Optional[str] = None) -> bool:
    row = conn.execute("SELECT article_id FROM articles WHERE slug = ?", (slug,)).fetchone()
    return row is not None and row["article_id"] != except_id


# ---------------------------------------------------------------- 1. Creación
@router.post("/articles", response_model=ArticleCreated, status_code=201, tags=["Blog"],
             summary="Creación de artículo en borrador")
def create_article(
    data: ArticleIn,
    response: Response,
    conn: sqlite3.Connection = Depends(get_db),
    idempotency_key: Optional[str] = Header(default=None),
):
    scope = "POST /articles"
    cached = idem_get(conn, idempotency_key, scope)
    if cached:
        response.status_code = cached[0]
        return cached[1]

    slug = data.slug or slugify(data.title)
    if not valid_slug(slug):
        raise HTTPException(status_code=422, detail="No se pudo generar un slug válido desde el título; envía uno en 'slug'")
    if _slug_taken(conn, slug):
        raise HTTPException(status_code=409, detail="El slug ya está registrado")

    now, article_id = now_iso(), uuid7()
    try:
        conn.execute(
            "INSERT INTO articles (article_id, slug, title, category, display_date, summary, body, status, created_at, updated_at) "
            "VALUES (?,?,?,?,?,?,?, 'BORRADOR', ?, ?)",
            (article_id, slug, data.title, data.category, data.display_date.isoformat(), data.summary, data.body, now, now),
        )
    except sqlite3.IntegrityError:
        raise HTTPException(status_code=409, detail="El slug ya está registrado")
    body = {"article_id": article_id, "slug": slug, "status": "BORRADOR", "updated_at": now}
    idem_save(conn, idempotency_key, scope, 201, body)
    conn.commit()
    return body


# ---------------------------------------------------------------- 2. Listado
@router.get("/articles", response_model=ArticleList, tags=["Blog"], summary="Consulta y listado de artículos")
def list_articles(
    q: Optional[str] = Query(default=None, min_length=1, max_length=100, description="Busca en el título"),
    category: Optional[str] = Query(default=None, min_length=2, max_length=30),
    status: Optional[Status] = None,
    cursor: Optional[str] = None,
    limit: int = Query(default=20, ge=1, le=50),
    conn: sqlite3.Connection = Depends(get_db),
):
    where, params = [], []
    if q:
        escapado = q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        where.append("title LIKE ? ESCAPE '\\'")
        params.append(f"%{escapado}%")
    if category:
        where.append("category = ? COLLATE NOCASE")
        params.append(category)
    if status:
        where.append("status = ?")
        params.append(status)
    if cursor:
        try:
            fecha, ident = decode_cursor(cursor)
        except ValueError:
            raise HTTPException(status_code=422, detail="Cursor inválido")
        where.append("(display_date < ? OR (display_date = ? AND article_id < ?))")
        params += [fecha, fecha, ident]

    sql = "SELECT article_id, slug, title, category, display_date, status, updated_at FROM articles"
    if where:
        sql += " WHERE " + " AND ".join(where)
    sql += " ORDER BY display_date DESC, article_id DESC LIMIT ?"
    rows = conn.execute(sql, params + [limit + 1]).fetchall()

    next_cursor = None
    if len(rows) > limit:
        rows = rows[:limit]
        next_cursor = encode_cursor(rows[-1]["display_date"], rows[-1]["article_id"])
    return {"items": [dict(r) for r in rows], "next_cursor": next_cursor}


# ---------------------------------------------------------------- 8. Categorías
@router.get("/categories", response_model=CategoryList, tags=["Blog"], summary="Listado de categorías")
def list_categories(conn: sqlite3.Connection = Depends(get_db)):
    rows = conn.execute(
        "SELECT category AS name, COUNT(*) AS articles_count FROM articles GROUP BY category ORDER BY category COLLATE NOCASE"
    ).fetchall()
    return {"items": [dict(r) for r in rows]}


# ---------------------------------------------------------------- 9. Instantánea para el pipeline
@router.get("/published-snapshot", response_model=Snapshot, tags=["Pipeline"],
            summary="Instantánea de artículos publicados")
def published_snapshot(conn: sqlite3.Connection = Depends(get_db)):
    return {"snapshot_id": uuid7(), "generated_at": now_iso(), "items": pipeline.snapshot_items(conn)}


# ---------------------------------------------------------------- 3. Obtención individual
@router.get("/articles/{article_id}", response_model=ArticleDetail, tags=["Blog"],
            summary="Obtención de artículo individual")
def get_article(article_id: str, conn: sqlite3.Connection = Depends(get_db)):
    return dict(_article_or_404(conn, article_id))


# ---------------------------------------------------------------- 4. Edición
@router.put("/articles/{article_id}", response_model=ArticleChange, tags=["Blog"], summary="Edición de artículo")
def update_article(
    article_id: str,
    data: ArticleIn,
    response: Response,
    background: BackgroundTasks,
    conn: sqlite3.Connection = Depends(get_db),
):
    row = _article_or_404(conn, article_id)
    slug = data.slug or row["slug"]
    if slug != row["slug"]:
        if row["published_at"]:
            raise HTTPException(status_code=409, detail="El slug es inmutable después de la primera publicación")
        if _slug_taken(conn, slug, article_id):
            raise HTTPException(status_code=409, detail="El slug ya está registrado")

    now = now_iso()
    try:
        conn.execute(
            "UPDATE articles SET slug=?, title=?, category=?, display_date=?, summary=?, body=?, updated_at=? WHERE article_id=?",
            (slug, data.title, data.category, data.display_date.isoformat(), data.summary, data.body, now, article_id),
        )
    except sqlite3.IntegrityError:
        raise HTTPException(status_code=409, detail="El slug ya está registrado")
    conn.commit()

    triggered = recompile_or_202(conn, response, background, "blog") if row["status"] == "PUBLICADO" else False
    return {"article_id": article_id, "status": row["status"], "updated_at": now, "recompilation_triggered": triggered}


# ---------------------------------------------------------------- 5. Publicación
@router.post("/articles/{article_id}/publish", response_model=PublishResult, tags=["Blog"],
             summary="Publicación de artículo")
def publish_article(
    article_id: str,
    response: Response,
    background: BackgroundTasks,
    conn: sqlite3.Connection = Depends(get_db),
    idempotency_key: Optional[str] = Header(default=None),
):
    scope = f"POST /articles/{article_id}/publish"
    cached = idem_get(conn, idempotency_key, scope)
    if cached:
        response.status_code = cached[0]
        return cached[1]

    row = _article_or_404(conn, article_id)
    if row["status"] != "BORRADOR":
        raise HTTPException(status_code=409, detail="Solo se puede publicar un artículo en BORRADOR")

    now = now_iso()
    published_at = row["published_at"] or now  # solo se asigna en la primera publicación
    conn.execute(
        "UPDATE articles SET status='PUBLICADO', published_at=?, updated_at=? WHERE article_id=?",
        (published_at, now, article_id),
    )
    conn.commit()

    triggered = recompile_or_202(conn, response, background, "blog")
    body = {"article_id": article_id, "status": "PUBLICADO", "published_at": published_at,
            "recompilation_triggered": triggered}
    idem_save(conn, idempotency_key, scope, response.status_code or 200, body)
    conn.commit()
    return body


# ---------------------------------------------------------------- 6. Despublicación
@router.post("/articles/{article_id}/unpublish", response_model=ArticleChange, tags=["Blog"],
             summary="Despublicación de artículo")
def unpublish_article(
    article_id: str,
    response: Response,
    background: BackgroundTasks,
    conn: sqlite3.Connection = Depends(get_db),
    idempotency_key: Optional[str] = Header(default=None),
):
    scope = f"POST /articles/{article_id}/unpublish"
    cached = idem_get(conn, idempotency_key, scope)
    if cached:
        response.status_code = cached[0]
        return cached[1]

    row = _article_or_404(conn, article_id)
    if row["status"] != "PUBLICADO":
        raise HTTPException(status_code=409, detail="Solo se puede despublicar un artículo PUBLICADO")

    now = now_iso()
    conn.execute("UPDATE articles SET status='BORRADOR', updated_at=? WHERE article_id=?", (now, article_id))
    conn.commit()

    triggered = recompile_or_202(conn, response, background, "blog")
    body = {"article_id": article_id, "status": "BORRADOR", "updated_at": now, "recompilation_triggered": triggered}
    idem_save(conn, idempotency_key, scope, response.status_code or 200, body)
    conn.commit()
    return body


# ---------------------------------------------------------------- 7. Eliminación física
@router.delete("/articles/{article_id}", status_code=204, tags=["Blog"], summary="Eliminación física de artículo")
def delete_article(
    article_id: str,
    background: BackgroundTasks,
    confirm: bool = Query(default=False, description="Debe ser true: la Consola lo envía tras la ventana de confirmación"),
    conn: sqlite3.Connection = Depends(get_db),
):
    row = _article_or_404(conn, article_id)
    if not confirm:
        raise HTTPException(status_code=422, detail="Falta la confirmación: envía confirm=true")
    conn.execute("DELETE FROM articles WHERE article_id = ?", (article_id,))
    conn.commit()
    if row["status"] == "PUBLICADO":
        background.add_task(pipeline.recompile_standalone, "blog")
    return Response(status_code=204)

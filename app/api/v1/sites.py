"""Gestión de sitios: permite crear y administrar múltiples blogs y landings independientes.

Endpoints:
    GET    /api/v1/sites                 Listar sitios
    POST   /api/v1/sites                 Crear sitio
    GET    /api/v1/sites/{site_id}       Obtener sitio
    PUT    /api/v1/sites/{site_id}       Editar sitio
    DELETE /api/v1/sites/{site_id}       Eliminar sitio (y todo su contenido)
"""

import sqlite3
from typing import Optional

from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, Query, Response
from pydantic import BaseModel

from ...common import get_or_404, idem_get, idem_save, recompile_or_202
from ...db import get_db
from ...schemas.sites import SiteIn, SiteOut, SiteResult
from ...utils import now_iso, uuid7

router = APIRouter(prefix="/api/v1/sites", tags=["Sitios"])


def _site_or_404(conn: sqlite3.Connection, site_id: str) -> sqlite3.Row:
    return get_or_404(conn, "sites", "site_id", site_id, "Sitio")


@router.get("", response_model=list[SiteOut], summary="Listar sitios")
def list_sites(conn: sqlite3.Connection = Depends(get_db)):
    rows = conn.execute("SELECT * FROM sites ORDER BY name ASC").fetchall()
    return [dict(r) for r in rows]


@router.post("", response_model=SiteResult, status_code=201, summary="Crear sitio")
def create_site(
    data: SiteIn,
    response: Response,
    background: BackgroundTasks,
    conn: sqlite3.Connection = Depends(get_db),
    idempotency_key: Optional[str] = Header(default=None),
):
    scope = "POST /api/v1/sites"
    cached = idem_get(conn, idempotency_key, scope)
    if cached:
        response.status_code = cached[0]
        return cached[1]

    now, new_id = now_iso(), uuid7()
    try:
        conn.execute(
            "INSERT INTO sites (site_id, name, type, output_path, created_at, updated_at) "
            "VALUES (?,?,?,?,?,?)",
            (new_id, data.name, data.type, data.output_path, now, now),
        )
    except sqlite3.IntegrityError:
        raise HTTPException(status_code=409, detail="El sitio ya existe")
    conn.commit()

    row = get_or_404(conn, "sites", "site_id", new_id, "Sitio")
    body = dict(row)
    idem_save(conn, idempotency_key, scope, 201, body)
    conn.commit()
    return body


@router.get("/{site_id}", response_model=SiteOut, summary="Obtener sitio")
def get_site(site_id: str, conn: sqlite3.Connection = Depends(get_db)):
    return dict(_site_or_404(conn, site_id))


@router.put("/{site_id}", response_model=SiteResult, summary="Editar sitio")
def update_site(
    site_id: str,
    data: SiteIn,
    response: Response,
    background: BackgroundTasks,
    conn: sqlite3.Connection = Depends(get_db),
    idempotency_key: Optional[str] = Header(default=None),
):
    scope = f"PUT /api/v1/sites/{site_id}"
    cached = idem_get(conn, idempotency_key, scope)
    if cached:
        response.status_code = cached[0]
        return cached[1]

    row = _site_or_404(conn, site_id)
    now = now_iso()
    conn.execute(
        "UPDATE sites SET name=?, type=?, output_path=?, updated_at=? WHERE site_id=?",
        (data.name, data.type, data.output_path, now, site_id),
    )
    conn.commit()

    updated = dict(_site_or_404(conn, site_id))
    idem_save(conn, idempotency_key, scope, 200, updated)
    conn.commit()
    return updated


@router.delete("/{site_id}", status_code=204, summary="Eliminar sitio")
def delete_site(
    site_id: str,
    background: BackgroundTasks,
    confirm: bool = Query(default=False, description="Debe ser true para confirmar la eliminación"),
    conn: sqlite3.Connection = Depends(get_db),
):
    row = _site_or_404(conn, site_id)
    if not confirm:
        raise HTTPException(status_code=422, detail="Falta la confirmación: envía confirm=true")

    # Eliminar todo el contenido del sitio
    conn.execute("DELETE FROM articles WHERE site_id = ?", (site_id,))
    conn.execute("DELETE FROM landing_projects WHERE site_id = ?", (site_id,))
    conn.execute("DELETE FROM landing_events WHERE site_id = ?", (site_id,))
    conn.execute("DELETE FROM landing_certifications WHERE site_id = ?", (site_id,))
    conn.execute("DELETE FROM sites WHERE site_id = ?", (site_id,))
    conn.commit()

    return Response(status_code=204)
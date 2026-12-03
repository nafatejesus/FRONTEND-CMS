"""Módulo de la landing: proyectos, eventos y certificaciones.

Los tres tipos de contenido funcionan igual, así que sus rutas se generan con una misma fábrica:

    POST   /api/v1/landing/{tipo}                      crear
    GET    /api/v1/landing/{tipo}                      listar (?visible=true|false)
    GET    /api/v1/landing/{tipo}/{id}                 obtener
    PUT    /api/v1/landing/{tipo}/{id}                 editar
    PATCH  /api/v1/landing/{tipo}/{id}/visibility      mostrar u ocultar
    DELETE /api/v1/landing/{tipo}/{id}?confirm=true    eliminar

más GET /api/v1/landing/published-snapshot para el pipeline.
Nota: este archivo no usa `from __future__ import annotations`, porque FastAPI necesita las clases reales.
"""
import json
import sqlite3
from dataclasses import dataclass, field
from typing import Optional

from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, Query, Response

from ...core import pipeline
from ...common import get_or_404, idem_get, idem_save, recompile_or_202
from ...db import get_db
from ...schemas.landing import (
    CertificationIn,
    CertificationList,
    CertificationOut,
    CertificationResult,
    EventIn,
    EventList,
    EventOut,
    EventResult,
    LandingSnapshot,
    ProjectIn,
    ProjectList,
    ProjectOut,
    ProjectResult,
    VisibilityIn,
)
from ...utils import now_iso, uuid7

router = APIRouter(prefix="/api/v1/landing")


@dataclass
class Kind:
    path: str          # segmento de la URL
    table: str
    id_col: str
    label: str         # para mensajes: "Proyecto"
    In: type
    Out: type
    Result: type
    List: type
    data_cols: list[str]
    json_cols: list[str] = field(default_factory=list)


def _to_dict(kind: Kind, row: sqlite3.Row) -> dict:
    d = dict(row)
    for c in kind.json_cols:
        d[c] = json.loads(d[c])
    d["visible"] = bool(d["visible"])
    return d


def _prep(kind: Kind, col: str, value):
    return json.dumps(value, ensure_ascii=False) if col in kind.json_cols else value


def _next_position(conn: sqlite3.Connection, table: str, site_id: str = "default") -> int:
    return conn.execute(
        f"SELECT COALESCE(MAX(position), 0) + 1 FROM {table} WHERE site_id = ?",
        (site_id,),
    ).fetchone()[0]


def build_routes(kind: Kind) -> None:
    In, Out, Result, ListModel = kind.In, kind.Out, kind.Result, kind.List
    base = f"/{kind.path}"
    tag = "Landing"

    @router.post(base, response_model=Result, status_code=201, tags=[tag], summary=f"Crear {kind.label.lower()}")
    def create(
        data: In,
        response: Response,
        background: BackgroundTasks,
        conn: sqlite3.Connection = Depends(get_db),
        idempotency_key: Optional[str] = Header(default=None),
    ):
        scope = f"POST /landing/{kind.path}"
        cached = idem_get(conn, idempotency_key, scope)
        if cached:
            response.status_code = cached[0]
            return cached[1]

        now, new_id = now_iso(), uuid7()
        site_id = data.site_id or "default"
        position = data.position or _next_position(conn, kind.table, site_id)
        values = data.model_dump()
        cols = [kind.id_col, "site_id", *kind.data_cols, "visible", "position", "created_at", "updated_at"]
        params = [new_id, site_id, *[_prep(kind, c, values[c]) for c in kind.data_cols], int(data.visible), position, now, now]
        conn.execute(
            f"INSERT INTO {kind.table} ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))})", params
        )
        conn.commit()

        triggered = recompile_or_202(conn, response, background, "landing", site_id) if data.visible else False
        body = {**_to_dict(kind, get_or_404(conn, kind.table, kind.id_col, new_id, kind.label)),
                "recompilation_triggered": triggered}
        idem_save(conn, idempotency_key, scope, response.status_code or 201, body)
        conn.commit()
        return body

    @router.get(base, response_model=ListModel, tags=[tag], summary=f"Listar {kind.path}")
    def list_items(
        visible: Optional[bool] = Query(default=None, description="Filtra por visibilidad"),
        site_id: Optional[str] = Query(default=None, description="Filtrar por sitio"),
        conn: sqlite3.Connection = Depends(get_db),
    ):
        sql, params = f"SELECT * FROM {kind.table}", []
        conditions = []
        if visible is not None:
            conditions.append("visible = ?")
            params.append(int(visible))
        if site_id is not None:
            conditions.append("site_id = ?")
            params.append(site_id)
        if conditions:
            sql += " WHERE " + " AND ".join(conditions)
        sql += " ORDER BY position ASC, created_at ASC"
        return {"items": [_to_dict(kind, r) for r in conn.execute(sql, params).fetchall()]}

    @router.get(f"{base}/{{item_id}}", response_model=Out, tags=[tag], summary=f"Obtener {kind.label.lower()}")
    def get_item(item_id: str, conn: sqlite3.Connection = Depends(get_db)):
        return _to_dict(kind, get_or_404(conn, kind.table, kind.id_col, item_id, kind.label))

    @router.put(f"{base}/{{item_id}}", response_model=Result, tags=[tag], summary=f"Editar {kind.label.lower()}")
    def update_item(
        item_id: str,
        data: In,
        response: Response,
        background: BackgroundTasks,
        conn: sqlite3.Connection = Depends(get_db),
    ):
        row = get_or_404(conn, kind.table, kind.id_col, item_id, kind.label)
        values = data.model_dump()
        site_id = data.site_id or row["site_id"]
        position = data.position or row["position"]
        sets = ", ".join(f"{c} = ?" for c in kind.data_cols) + ", site_id = ?, visible = ?, position = ?, updated_at = ?"
        params = [*[_prep(kind, c, values[c]) for c in kind.data_cols], site_id, int(data.visible), position, now_iso(), item_id]
        conn.execute(f"UPDATE {kind.table} SET {sets} WHERE {kind.id_col} = ?", params)
        conn.commit()

        # se avisa al pipeline si el elemento se veía antes o se ve ahora
        triggered = (
            recompile_or_202(conn, response, background, "landing", site_id) if (row["visible"] or data.visible) else False
        )
        return {**_to_dict(kind, get_or_404(conn, kind.table, kind.id_col, item_id, kind.label)),
                "recompilation_triggered": triggered}

    @router.patch(f"{base}/{{item_id}}/visibility", response_model=Result, tags=[tag],
                  summary=f"Mostrar u ocultar {kind.label.lower()}")
    def set_visibility(
        item_id: str,
        data: VisibilityIn,
        response: Response,
        background: BackgroundTasks,
        conn: sqlite3.Connection = Depends(get_db),
    ):
        row = get_or_404(conn, kind.table, kind.id_col, item_id, kind.label)
        triggered = False
        if bool(row["visible"]) != data.visible:  # si no cambia nada, no hay nada que regenerar
            conn.execute(
                f"UPDATE {kind.table} SET visible = ?, updated_at = ? WHERE {kind.id_col} = ?",
                (int(data.visible), now_iso(), item_id),
            )
            conn.commit()
            triggered = recompile_or_202(conn, response, background, "landing", row["site_id"])
        return {**_to_dict(kind, get_or_404(conn, kind.table, kind.id_col, item_id, kind.label)),
                "recompilation_triggered": triggered}

    @router.delete(f"{base}/{{item_id}}", status_code=204, tags=[tag], summary=f"Eliminar {kind.label.lower()}")
    def delete_item(
        item_id: str,
        background: BackgroundTasks,
        confirm: bool = Query(default=False, description="Debe ser true: la Consola lo envía tras la ventana de confirmación"),
        conn: sqlite3.Connection = Depends(get_db),
    ):
        row = get_or_404(conn, kind.table, kind.id_col, item_id, kind.label)
        if not confirm:
            raise HTTPException(status_code=422, detail="Falta la confirmación: envía confirm=true")
        conn.execute(f"DELETE FROM {kind.table} WHERE {kind.id_col} = ?", (item_id,))
        conn.commit()
        if row["visible"]:
            background.add_task(pipeline.recompile_standalone, "landing")
        return Response(status_code=204)


@router.get("/published-snapshot", response_model=LandingSnapshot, tags=["Pipeline"],
            summary="Instantánea de la landing (solo elementos visibles)")
def landing_snapshot(conn: sqlite3.Connection = Depends(get_db), site_id: Optional[str] = Query(default=None)):
    return {"snapshot_id": uuid7(), "generated_at": now_iso(), **pipeline.landing_snapshot(conn, site_id)}


# La ruta fija /published-snapshot se declara antes que las rutas con {item_id} por claridad;
# no chocan porque cada tipo cuelga de su propio segmento (/projects, /events, /certifications).
KINDS = [
    Kind("projects", "landing_projects", "project_id", "Proyecto", ProjectIn, ProjectOut, ProjectResult,
         ProjectList, ["site_id", "title", "description", "technologies"], ["technologies"]),
    Kind("events", "landing_events", "event_id", "Evento", EventIn, EventOut, EventResult,
         EventList, ["site_id", "tag", "title", "description", "image", "alt_text"]),
    Kind("certifications", "landing_certifications", "certification_id", "Certificación", CertificationIn,
         CertificationOut, CertificationResult, CertificationList, ["site_id", "name", "institution", "year"]),
]
for _kind in KINDS:
    build_routes(_kind)

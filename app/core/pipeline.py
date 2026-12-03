"""Relevo hacia el pipeline de compilación estática.

El CMS no sirve contenido a los visitantes: cuando algo visible cambia, regenera el archivo de datos del
sitio afectado y/o avisa a un webhook.

  scope "blog"    -> POSTS_JS_PATH    (posts.js)
  scope "landing" -> LANDING_JS_PATH  (landing-data.js)
"""
import json
import os
import sqlite3
import time
from typing import Optional

import httpx

from .. import config
from ..db import connect
from ..utils import now_iso

SNAPSHOT_SQL = """
    SELECT slug, title, category, display_date, summary, body
    FROM articles
    WHERE status = 'PUBLICADO'
    ORDER BY display_date DESC, article_id DESC
"""


# ------------------------------------------------------------------ blog
def snapshot_items(conn: sqlite3.Connection) -> list[dict]:
    return [dict(r) for r in conn.execute(SNAPSHOT_SQL).fetchall()]


def _js(value: str) -> str:
    # JSON es un subconjunto válido de literales de cadena de JavaScript.
    return json.dumps(value, ensure_ascii=False)


def render_posts_js(items: list[dict]) -> str:
    """Genera el posts.js con el mismo formato que usa app.js del blog (id, fecha, cat, titulo, resumen, cuerpo)."""
    header = (
        "// Archivo generado por el CMS (blog-cms-api). No lo edites a mano: se sobrescribe al publicar.\n"
        '// Fecha en formato AAAA-MM-DD. En "cuerpo": línea en blanco = nuevo párrafo, "## " = subtítulo, `código` = código en línea.\n'
    )
    if not items:
        return header + "const POSTS = [];\n"
    bloques = []
    for it in items:
        bloques.append(
            "  {\n"
            f"    id: {_js(it['slug'])},\n"
            f"    fecha: {_js(str(it['display_date']))},\n"
            f"    cat: {_js(it['category'])},\n"
            f"    titulo: {_js(it['title'])},\n"
            f"    resumen: {_js(it['summary'])},\n"
            f"    cuerpo: {_js(it['body'])}\n"
            "  }"
        )
    return header + "const POSTS = [\n" + ",\n".join(bloques) + "\n];\n"


# ------------------------------------------------------------------ landing
def landing_snapshot(conn: sqlite3.Connection, site_id: Optional[str] = None) -> dict:
    """Solo elementos visibles, en el orden elegido (position).
    Si se pasa site_id, filtra solo los elementos de ese sitio.
    """
    orden = " WHERE visible = 1"
    params: list = []
    if site_id is not None:
        orden += " AND site_id = ?"
        params.append(site_id)
    orden += " ORDER BY position ASC, created_at ASC"
    proyectos = [
        {"title": r["title"], "description": r["description"], "technologies": json.loads(r["technologies"])}
        for r in conn.execute("SELECT title, description, technologies FROM landing_projects" + orden, params)
    ]
    eventos = [
        dict(r) for r in conn.execute("SELECT tag, title, description, image, alt_text FROM landing_events" + orden, params)
    ]
    certs = [dict(r) for r in conn.execute("SELECT name, institution, year FROM landing_certifications" + orden, params)]
    return {"projects": proyectos, "events": eventos, "certifications": certs}


def render_landing_js(snap: dict) -> str:
    """Genera landing-data.js: const LANDING = { proyectos, eventos, certificaciones }."""
    datos = {
        "proyectos": [
            {"titulo": p["title"], "descripcion": p["description"], "tecnologias": p["technologies"]}
            for p in snap["projects"]
        ],
        "eventos": [
            {"etiqueta": e["tag"], "titulo": e["title"], "descripcion": e["description"],
             "imagen": e["image"], "alt": e["alt_text"]}
            for e in snap["events"]
        ],
        "certificaciones": [
            {"nombre": c["name"], "institucion": c["institution"], "anio": c["year"]}
            for c in snap["certifications"]
        ],
    }
    return (
        "// Archivo generado por el CMS (blog-cms-api). No lo edites a mano: se sobrescribe al cambiar el contenido.\n"
        "const LANDING = " + json.dumps(datos, ensure_ascii=False, indent=2) + ";\n"
    )


# ------------------------------------------------------------------ relevo
def _write_atomic(path: str, contenido: str) -> None:
    tmp = f"{path}.tmp"
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        f.write(contenido)
    os.replace(tmp, path)  # escritura atómica: el sitio nunca lee un archivo a medias


def write_posts_js(conn: sqlite3.Connection, path: str) -> None:
    _write_atomic(path, render_posts_js(snapshot_items(conn)))


def write_landing_js(conn: sqlite3.Connection, path: str, site_id: Optional[str] = None) -> None:
    _write_atomic(path, render_landing_js(landing_snapshot(conn, site_id)))


def recompile(conn: sqlite3.Connection, scope: str = "blog", site_id: Optional[str] = None) -> str:
    """Avisa al pipeline. Devuelve 'done', 'pending' (falló o excedió el timeout) u 'off' (nada configurado).

    Si se pasa site_id, usa el output_path de ese sitio desde la tabla sites.
    """
    hecho = False
    if scope == "landing":
        ruta = _get_site_output_path(conn, site_id) if site_id else config.landing_js_path()
        if ruta:
            write_landing_js(conn, ruta, site_id)
            hecho = True
    else:
        ruta = config.posts_js_path()
        if ruta:
            write_posts_js(conn, ruta)
            hecho = True
    url = config.webhook_url()
    if url:
        try:
            r = httpx.post(
                url,
                json={"event": "content_changed", "module": scope, "site_id": site_id, "generated_at": now_iso()},
                timeout=config.webhook_timeout(),
            )
            r.raise_for_status()
            hecho = True
        except httpx.HTTPError:
            return "pending"
    return "done" if hecho else "off"


def _get_site_output_path(conn: sqlite3.Connection, site_id: str) -> Optional[str]:
    """Obtiene el output_path de un sitio desde la tabla sites."""
    row = conn.execute("SELECT output_path FROM sites WHERE site_id = ?", (site_id,)).fetchone()
    return row["output_path"] if row else None


def retry_recompile(scope: str = "blog", attempts: int = 3, delay_sec: float = 5.0, site_id: Optional[str] = None) -> None:
    """Reintenta en segundo plano tras una respuesta 202."""
    for i in range(attempts):
        conn = connect()
        try:
            if recompile(conn, scope, site_id) != "pending":
                return
        finally:
            conn.close()
        if i < attempts - 1:
            time.sleep(delay_sec)


def recompile_standalone(scope: str = "blog") -> None:
    """Para eliminaciones: avisa sin bloquear la respuesta (reintenta si falla)."""
    retry_recompile(scope)

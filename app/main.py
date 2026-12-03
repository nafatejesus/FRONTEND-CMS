"""blog-cms-api: API única del CMS (blog + landing).

Módulos:
  app/blog.py     -> /api/v1/articles, /categories, /published-snapshot
  app/landing.py  -> /api/v1/landing/projects, /events, /certifications, /published-snapshot

Panel de administración (HTML + CSS + JS, sin instalar nada más): http://localhost:8000/admin/
"""
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import RedirectResponse
from fastapi.staticfiles import StaticFiles

from . import config
from .api.v1 import analytics, blog, images, landing, sites
from .db import init_db


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    yield


app = FastAPI(
    title="blog-cms-api",
    version="2.0.0",
    description="API única del CMS: gestiona los artículos del blog y el contenido de la landing profesional "
    "(proyectos, eventos y certificaciones), entrega al pipeline estático lo que está publicado y recoge "
    "las métricas de visitas de ambos sitios. No sirve contenido a los visitantes.",
    lifespan=lifespan,
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=config.cors_origins(),
    allow_methods=["*"],
    allow_headers=["*"],
)
app.include_router(blog.router)
app.include_router(landing.router)
app.include_router(images.router)
app.include_router(sites.router)
app.include_router(analytics.router)

ADMIN_DIR = Path(__file__).resolve().parent / "static" / "admin"
TRACK_DIR = Path(__file__).resolve().parent / "static" / "track"


class NoCacheStaticFiles(StaticFiles):
    """Que el navegador siempre pida la última versión del panel (útil mientras lo editas)."""

    async def get_response(self, path, scope):
        response = await super().get_response(path, scope)
        response.headers["Cache-Control"] = "no-cache"
        return response


@app.get("/health", tags=["Sistema"], summary="Estado del servicio")
def health():
    return {"status": "ok"}


@app.get("/api/v1/system/status", tags=["Sistema"], summary="Estado de la conexión con los sitios")
def system_status():
    """Dice si están configuradas las rutas que el CMS reescribe (no revela las rutas)."""
    return {
        "blog_file_configured": config.posts_js_path() is not None,
        "landing_file_configured": config.landing_js_path() is not None,
        "webhook_configured": config.webhook_url() is not None,
        "images_url_prefix": config.images_url_prefix(),
    }


@app.get("/", include_in_schema=False)
def root():
    return RedirectResponse("/admin/")


# Debe ir al final: son montajes y atienden todo lo que empiece con /admin o /track
app.mount("/track", NoCacheStaticFiles(directory=TRACK_DIR), name="track")
app.mount("/admin", NoCacheStaticFiles(directory=ADMIN_DIR, html=True), name="admin")

# Servir las imágenes subidas (vista previa en el CMS) si IMAGES_DIR está configurado.
_IMAGES_DIR = config.images_dir()
if _IMAGES_DIR:
    directorio = Path(_IMAGES_DIR)
    try:
        directorio.mkdir(parents=True, exist_ok=True)
    except OSError:
        pass  # si no se puede crear, simplemente no se sirven imágenes estáticas
    app.mount(
        config.images_url_prefix(),
        NoCacheStaticFiles(directory=directorio),
        name="images",
    )

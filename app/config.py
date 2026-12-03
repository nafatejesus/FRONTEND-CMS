"""Configuración del CMS.

Las rutas se toman de variables de entorno o, si existe, de un archivo `.env` en la carpeta del proyecto
(la que contiene `app/` y `seed.py`). Ejemplo de `.env`:

    BLOG_DB_PATH='C:\\Users\\Tu\\Documents\\blog-cms-api\\blog_cms.db'
    POSTS_JS_PATH='C:\\Users\\Tu\\Documents\\Blog\\posts.js'
    LANDING_JS_PATH='C:\\Users\\Tu\\Documents\\Landing\\landing-data.js'

Una variable definida en la terminal tiene prioridad sobre el `.env`.
El `.env` se lee al iniciar: si lo cambias, reinicia la API.
"""
import os
from pathlib import Path

ENV_FILE = Path(__file__).resolve().parent.parent / ".env"


def _load_env_file(path: Path = ENV_FILE) -> None:
    """Vuelca en os.environ las líneas CLAVE=valor del archivo (sin pisar lo ya definido)."""
    try:
        lineas = path.read_text(encoding="utf-8-sig").splitlines()
    except OSError:
        return  # no hay .env: se usan solo las variables de la terminal
    for cruda in lineas:
        linea = cruda.strip()
        if not linea or linea.startswith("#") or "=" not in linea:
            continue
        if linea.startswith("export "):
            linea = linea[len("export "):].lstrip()
        clave, _, valor = linea.partition("=")
        clave, valor = clave.strip(), valor.strip()
        if len(valor) >= 2 and valor[0] == valor[-1] and valor[0] in "\"'":
            valor = valor[1:-1]  # se quitan las comillas; las barras \ se respetan tal cual
        if clave:
            os.environ.setdefault(clave, valor)


_load_env_file()


def db_path() -> str:
    return os.environ.get("BLOG_DB_PATH", "blog_cms.db")


def posts_js_path() -> str | None:
    """Ruta donde el CMS escribe el posts.js del blog. Si no se define, no se genera el archivo."""
    return os.environ.get("POSTS_JS_PATH") or None


def landing_js_path() -> str | None:
    """Ruta donde el CMS escribe el landing-data.js de la landing. Si no se define, no se genera el archivo."""
    return os.environ.get("LANDING_JS_PATH") or None


def webhook_url() -> str | None:
    """URL del pipeline de compilación estática a la que se avisa de cada cambio publicado."""
    return os.environ.get("PIPELINE_WEBHOOK_URL") or None


def webhook_timeout() -> float:
    return float(os.environ.get("PIPELINE_TIMEOUT_SEC", "10"))


def cors_origins() -> list[str]:
    raw = os.environ.get("CORS_ORIGINS", "*")
    return [o.strip() for o in raw.split(",") if o.strip()]


def images_dir() -> str | None:
    """Carpeta absoluta donde se guardan las imágenes subidas desde el CMS.
    Si no se define, la subida de imágenes no está disponible."""
    return os.environ.get("IMAGES_DIR") or None


def images_url_prefix() -> str:
    """Prefijo de URL bajo el cual el CMS sirve las imágenes subidas (para vista previa)."""
    return os.environ.get("IMAGES_URL_PREFIX", "/images")

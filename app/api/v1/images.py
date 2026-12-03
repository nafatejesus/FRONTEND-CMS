"""Subida de imágenes para el CMS.

Endpoints:
    POST /api/v1/images/upload   recibe un archivo (multipart/form-data),
                                 lo valida y lo guarda en IMAGES_DIR.
                                 Devuelve { path, url }.

La ruta devuelta en `path` es relativa a IMAGES_DIR y es la que se guarda
en el campo `image` de un evento de la landing.
"""

from pathlib import Path
from uuid import uuid4

from fastapi import APIRouter, File, HTTPException, UploadFile
from starlette.responses import JSONResponse

from ...config import images_dir, images_url_prefix

router = APIRouter(prefix="/api/v1/images")

EXTENSIONES_PERMITIDAS = {".jpg", ".jpeg", ".png", ".webp"}
TAMANO_MAXIMO = 5 * 1024 * 1024  # 5 MB


def _es_imagen_valida(nombre_archivo: str) -> bool:
    return Path(nombre_archivo).suffix.lower() in EXTENSIONES_PERMITIDAS


@router.post("/upload", summary="Subir una imagen y obtener su ruta relativa")
async def upload_image(file: UploadFile = File(...)):
    """Sube una imagen y devuelve su ruta relativa y su URL de vista previa."""
    ruta = images_dir()
    if not ruta:
        raise HTTPException(
            status_code=503,
            detail="La subida de imágenes no está configurada. Define IMAGES_DIR en .env y reinicia la API.",
        )

    nombre_original = file.filename or ""
    if not _es_imagen_valida(nombre_original):
        raise HTTPException(
            status_code=400,
            detail="Solo se permiten archivos JPG, PNG o WEBP.",
        )

    directorio = Path(ruta)
    try:
        directorio.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        raise HTTPException(status_code=500, detail=f"No se pudo crear la carpeta de imágenes: {exc}")

    # Leemos el contenido para validar el tamaño y guardarlo.
    contenido = await file.read()
    if len(contenido) > TAMANO_MAXIMO:
        raise HTTPException(status_code=400, detail="La imagen excede los 5 MB permitidos.")

    # Nombre único para evitar colisiones: uuid + extensión original.
    extension = Path(nombre_original).suffix.lower()
    nombre_archivo = f"{uuid4().hex}{extension}"
    destino = directorio / nombre_archivo

    try:
        destino.write_bytes(contenido)
    except OSError as exc:
        raise HTTPException(status_code=500, detail=f"No se pudo guardar la imagen: {exc}")

    prefijo_url = images_url_prefix().rstrip("/")
    ruta_relativa = nombre_archivo  # relativa a IMAGES_DIR
    url_vista_previa = f"{prefijo_url}/{nombre_archivo}"

    return JSONResponse({"path": ruta_relativa, "url": url_vista_previa})
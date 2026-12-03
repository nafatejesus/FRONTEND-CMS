from datetime import date
from typing import Optional

from pydantic import BaseModel, ConfigDict, Field


class SiteIn(BaseModel):
    """Datos para crear o editar un sitio."""

    model_config = ConfigDict(str_strip_whitespace=True)

    name: str = Field(min_length=3, max_length=100, description="Nombre del sitio, ej. 'Mi Portafolio'")
    type: str = Field(description="Tipo de sitio: 'blog' o 'landing'")
    output_path: str = Field(description="Ruta al archivo de salida, ej. posts.js o landing-data.js")


class SiteOut(BaseModel):
    """Datos de un sitio devueltos por la API."""

    site_id: str
    name: str
    type: str
    output_path: str
    created_at: str
    updated_at: str


class SiteResult(SiteOut):
    """Resultado de crear/editar un sitio."""
    pass
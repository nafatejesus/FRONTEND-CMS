from typing import Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator

# Ruta relativa dentro de la landing, p. ej. assets/expo.jpg (sin ".." ni "/" inicial)
IMAGE_PATTERN = r"(?i)^[a-z0-9_][a-z0-9_./-]*\.(jpg|jpeg|png|webp)$"


class _In(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)


# ------------------------------------------------------------ entrada
class ProjectIn(_In):
    title: str = Field(min_length=3, max_length=80)
    description: str = Field(min_length=20, max_length=400)
    technologies: list[str] = Field(min_length=1, max_length=10)
    visible: bool = True
    position: Optional[int] = Field(default=None, ge=1, le=999, description="Orden en la landing; si se omite, va al final")
    site_id: Optional[str] = Field(default=None, description="ID del sitio al que pertenece este proyecto")

    @field_validator("technologies")
    @classmethod
    def _check_tech(cls, v: list[str]) -> list[str]:
        limpias = [t.strip() for t in v]
        if any(not 1 <= len(t) <= 30 for t in limpias):
            raise ValueError("cada tecnología debe tener entre 1 y 30 caracteres")
        return limpias


class EventIn(_In):
    tag: str = Field(min_length=3, max_length=40)
    title: str = Field(min_length=5, max_length=120)
    description: str = Field(min_length=10, max_length=300)
    image: str = Field(max_length=200, pattern=IMAGE_PATTERN, description="Ruta relativa, p. ej. assets/expo.jpg")
    alt_text: str = Field(min_length=10, max_length=200, description="Texto alternativo (accesibilidad)")
    visible: bool = True
    position: Optional[int] = Field(default=None, ge=1, le=999)
    site_id: Optional[str] = Field(default=None, description="ID del sitio al que pertenece este evento")

    @field_validator("image")
    @classmethod
    def _check_image(cls, v: str) -> str:
        if ".." in v:
            raise ValueError("la ruta de la imagen no puede contener '..'")
        return v


class CertificationIn(_In):
    name: str = Field(min_length=3, max_length=120)
    institution: str = Field(min_length=2, max_length=80)
    year: int = Field(ge=1990, le=2100)
    visible: bool = True
    position: Optional[int] = Field(default=None, ge=1, le=999)
    site_id: Optional[str] = Field(default=None, description="ID del sitio al que pertenece esta certificación")


class VisibilityIn(_In):
    visible: bool


# ------------------------------------------------------------ salida
class ProjectOut(BaseModel):
    project_id: str
    site_id: str
    title: str
    description: str
    technologies: list[str]
    visible: bool
    position: int
    created_at: str
    updated_at: str


class EventOut(BaseModel):
    event_id: str
    site_id: str
    tag: str
    title: str
    description: str
    image: str
    alt_text: str
    visible: bool
    position: int
    created_at: str
    updated_at: str


class CertificationOut(BaseModel):
    certification_id: str
    site_id: str
    name: str
    institution: str
    year: int
    visible: bool
    position: int
    created_at: str
    updated_at: str


class ProjectResult(ProjectOut):
    recompilation_triggered: bool


class EventResult(EventOut):
    recompilation_triggered: bool


class CertificationResult(CertificationOut):
    recompilation_triggered: bool


class ProjectList(BaseModel):
    items: list[ProjectOut]


class EventList(BaseModel):
    items: list[EventOut]


class CertificationList(BaseModel):
    items: list[CertificationOut]


class ProjectSnap(BaseModel):
    title: str
    description: str
    technologies: list[str]


class EventSnap(BaseModel):
    tag: str
    title: str
    description: str
    image: str
    alt_text: str


class CertificationSnap(BaseModel):
    name: str
    institution: str
    year: int


class LandingSnapshot(BaseModel):
    snapshot_id: str
    generated_at: str
    projects: list[ProjectSnap]
    events: list[EventSnap]
    certifications: list[CertificationSnap]

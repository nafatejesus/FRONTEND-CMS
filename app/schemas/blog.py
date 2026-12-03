from datetime import date
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

Status = Literal["BORRADOR", "PUBLICADO"]
SLUG_PATTERN = r"^[a-z0-9]+(-[a-z0-9]+)*$"


class ArticleIn(BaseModel):
    """Campos del formulario 'Nuevo artículo' / 'Editar artículo'."""

    model_config = ConfigDict(
        str_strip_whitespace=True,
        json_schema_extra={
            "example": {
                "title": "Entendiendo async/await de una vez por todas",
                "category": "JavaScript",
                "display_date": "2025-06-05",
                "summary": "Promesas, asincronía y manejo de errores explicados con ejemplos sencillos.",
                "body": "`async/await` es una forma más legible de trabajar con promesas.\n\n## Manejo de errores\n\nUsa `try/catch`.",
            }
        },
    )

    title: str = Field(min_length=5, max_length=120)
    slug: Optional[str] = Field(default=None, min_length=3, max_length=80, pattern=SLUG_PATTERN)
    category: str = Field(min_length=2, max_length=30)
    display_date: date
    summary: str = Field(min_length=20, max_length=300)
    body: str = Field(min_length=1, max_length=50000)


class ArticleCreated(BaseModel):
    article_id: str
    slug: str
    status: Status
    updated_at: str


class ArticleListItem(BaseModel):
    article_id: str
    slug: str
    title: str
    category: str
    display_date: date
    status: Status
    updated_at: str


class ArticleList(BaseModel):
    items: list[ArticleListItem]
    next_cursor: Optional[str] = None


class ArticleDetail(BaseModel):
    article_id: str
    slug: str
    title: str
    category: str
    display_date: date
    summary: str
    body: str
    status: Status
    created_at: str
    updated_at: str
    published_at: Optional[str] = None


class ArticleChange(BaseModel):
    article_id: str
    status: Status
    updated_at: str
    recompilation_triggered: bool


class PublishResult(BaseModel):
    article_id: str
    status: Status
    published_at: str
    recompilation_triggered: bool


class CategoryItem(BaseModel):
    name: str
    articles_count: int


class CategoryList(BaseModel):
    items: list[CategoryItem]


class SnapshotItem(BaseModel):
    slug: str
    title: str
    category: str
    display_date: date
    summary: str
    body: str


class Snapshot(BaseModel):
    snapshot_id: str
    generated_at: str
    items: list[SnapshotItem]

import sqlite3

from .config import db_path

SCHEMA = """
-- Tabla de sitios: permite gestionar múltiples blogs y landings independientes
CREATE TABLE IF NOT EXISTS sites (
    site_id     TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    type        TEXT NOT NULL CHECK (type IN ('blog', 'landing')),
    output_path TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS articles (
    article_id   TEXT PRIMARY KEY,
    site_id      TEXT NOT NULL DEFAULT 'default',
    slug         TEXT NOT NULL UNIQUE,
    title        TEXT NOT NULL,
    category     TEXT NOT NULL,
    display_date TEXT NOT NULL,
    summary      TEXT NOT NULL,
    body         TEXT NOT NULL,
    status       TEXT NOT NULL CHECK (status IN ('BORRADOR', 'PUBLICADO')),
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL,
    published_at TEXT,
    FOREIGN KEY (site_id) REFERENCES sites(site_id)
);
CREATE INDEX IF NOT EXISTS idx_articles_orden ON articles (display_date DESC, article_id DESC);

CREATE TABLE IF NOT EXISTS landing_projects (
    project_id   TEXT PRIMARY KEY,
    site_id      TEXT NOT NULL DEFAULT 'default',
    title        TEXT NOT NULL,
    description  TEXT NOT NULL,
    technologies TEXT NOT NULL,            -- lista JSON de textos
    visible      INTEGER NOT NULL DEFAULT 1,
    position     INTEGER NOT NULL,
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL,
    FOREIGN KEY (site_id) REFERENCES sites(site_id)
);

CREATE TABLE IF NOT EXISTS landing_events (
    event_id     TEXT PRIMARY KEY,
    site_id      TEXT NOT NULL DEFAULT 'default',
    tag          TEXT NOT NULL,
    title        TEXT NOT NULL,
    description  TEXT NOT NULL,
    image        TEXT NOT NULL,
    alt_text     TEXT NOT NULL,
    visible      INTEGER NOT NULL DEFAULT 1,
    position     INTEGER NOT NULL,
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL,
    FOREIGN KEY (site_id) REFERENCES sites(site_id)
);

CREATE TABLE IF NOT EXISTS landing_certifications (
    certification_id TEXT PRIMARY KEY,
    site_id          TEXT NOT NULL DEFAULT 'default',
    name         TEXT NOT NULL,
    institution  TEXT NOT NULL,
    year         INTEGER NOT NULL,
    visible      INTEGER NOT NULL DEFAULT 1,
    position     INTEGER NOT NULL,
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL,
    FOREIGN KEY (site_id) REFERENCES sites(site_id)
);

CREATE TABLE IF NOT EXISTS idempotency_keys (
    key         TEXT NOT NULL,
    scope       TEXT NOT NULL,
    status_code INTEGER NOT NULL,
    body        TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    PRIMARY KEY (key, scope)
);

-- Métricas del blog y la landing. Un renglón por evento enviado por /track/analytics.js.
CREATE TABLE IF NOT EXISTS analytics_events (
    event_id      TEXT PRIMARY KEY,
    site          TEXT NOT NULL CHECK (site IN ('blog', 'landing')),
    event_type    TEXT NOT NULL,            -- pageview | impression | content_view | click | heartbeat
    path          TEXT,
    content_id    TEXT,
    content_title TEXT,
    category      TEXT,
    label         TEXT,
    referrer      TEXT,
    source        TEXT,                     -- Directo | Interno | Buscadores | Redes sociales | Sitios de referencia
    device        TEXT,
    browser       TEXT,
    os            TEXT,
    duration_sec  REAL NOT NULL DEFAULT 0,  -- segundos activos del latido
    scroll_pct    INTEGER NOT NULL DEFAULT 0,
    visitor_id    TEXT NOT NULL,
    session_id    TEXT NOT NULL,
    created_at    TEXT NOT NULL,
    day           TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_analytics_day ON analytics_events (day, site);
CREATE INDEX IF NOT EXISTS idx_analytics_visitor ON analytics_events (visitor_id, day);
CREATE INDEX IF NOT EXISTS idx_analytics_content ON analytics_events (content_id, day);
CREATE INDEX IF NOT EXISTS idx_analytics_realtime ON analytics_events (created_at);
"""


def connect() -> sqlite3.Connection:
    conn = sqlite3.connect(db_path(), timeout=10)
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    conn = connect()
    try:
        conn.executescript(SCHEMA)
        # Las métricas viejas se descartan solas: 400 días bastan para comparar años.
        conn.execute(
            "DELETE FROM analytics_events WHERE created_at < strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-400 days')"
        )
        # Migración: asegurar que exista el sitio por defecto y que todo el contenido existente le pertenezca
        _migrate_default_site(conn)
        conn.commit()
    finally:
        conn.close()


def _migrate_default_site(conn: sqlite3.Connection) -> None:
    """Crea el sitio 'Sitio Principal' si no existe y asigna todo el contenido sin sitio a él."""
    from .utils import now_iso, uuid7

    now = now_iso()
    default_id = "default"

    # Migración: agregar columnas site_id a tablas existentes si no existen
    for table in ("articles", "landing_projects", "landing_events", "landing_certifications"):
        cols = [r[1] for r in conn.execute(f"PRAGMA table_info({table})").fetchall()]
        if "site_id" not in cols:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN site_id TEXT NOT NULL DEFAULT 'default'")

    # Crear índices de site_id si no existen
    for idx, table in [
        ("idx_articles_site", "articles"),
        ("idx_landing_projects_site", "landing_projects"),
        ("idx_landing_events_site", "landing_events"),
        ("idx_landing_certifications_site", "landing_certifications"),
    ]:
        existing_idx = [r[1] for r in conn.execute(f"PRAGMA index_list({table})").fetchall()]
        if idx not in existing_idx:
            conn.execute(f"CREATE INDEX {idx} ON {table} (site_id)")

    # Verificar si ya existe algún sitio
    existing = conn.execute("SELECT site_id FROM sites LIMIT 1").fetchone()
    if existing is None:
        # Crear sitio por defecto
        conn.execute(
            "INSERT INTO sites (site_id, name, type, output_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
            (default_id, "Sitio Principal", "landing", "", now, now),
        )

    # Asignar site_id='default' a todo contenido que no tenga site_id
    conn.execute("UPDATE articles SET site_id = 'default' WHERE site_id IS NULL OR site_id = ''")
    conn.execute("UPDATE landing_projects SET site_id = 'default' WHERE site_id IS NULL OR site_id = ''")
    conn.execute("UPDATE landing_events SET site_id = 'default' WHERE site_id IS NULL OR site_id = ''")
    conn.execute("UPDATE landing_certifications SET site_id = 'default' WHERE site_id IS NULL OR site_id = ''")


def get_db():
    """Dependencia de FastAPI: una conexión por solicitud."""
    conn = connect()
    try:
        yield conn
    finally:
        conn.close()

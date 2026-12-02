# FRONTEND CMS

CMS para gestionar un blog y una landing page desde una API única construida con FastAPI y SQLite.

El proyecto incluye un panel web responsive, publicación de artículos, administración de proyectos, eventos y certificaciones, métricas de visitas y generación de archivos JavaScript para sitios estáticos.

## Características

- Panel administrativo claro y responsive con tema claro y oscuro
- Gestión completa de artículos, categorías y borradores
- Administración de proyectos, eventos y certificaciones
- Vista previa en vivo del contenido
- Métricas de visitas, visitantes, fuentes y dispositivos
- Generación automática de `posts.js` y `landing-data.js`
- API documentada con OpenAPI/Swagger
- Subida de imágenes y soporte para varios sitios

## Inicio rápido

```bash
python -m venv .venv

# Windows
.venv\Scripts\activate

# Linux / macOS
source .venv/bin/activate

python -m pip install -r requirements.txt
python seed.py
python -m uvicorn app.main:app --reload
```

Después abre:

- Panel: http://localhost:8000/admin/
- API: http://localhost:8000/docs
- Estado: http://localhost:8000/health

## Stack

- **Backend:** FastAPI
- **Base de datos:** SQLite
- **Panel:** HTML, CSS y JavaScript
- **Documentación:** OpenAPI / Swagger
- **Pruebas:** Pytest

## Instalación y configuración

Requiere Python 3.10 o superior.

Copia `.env.example` como `.env` y configura las rutas de salida de tus sitios:

```dotenv
BLOG_DB_PATH='C:\Users\TuUsuario\blog-cms-api\blog_cms.db'
POSTS_JS_PATH='C:\Users\TuUsuario\Blog\posts.js'
LANDING_JS_PATH='C:\Users\TuUsuario\Landing-Page\landing-data.js'
```

Comprueba la configuración:

```bash
python -c "from app import config; print(config.db_path()); print(config.posts_js_path()); print(config.landing_js_path())"
```

### Variables disponibles

| Variable | Descripción | Valor predeterminado |
|---|---|---|
| `BLOG_DB_PATH` | Ruta del archivo SQLite | `blog_cms.db` |
| `POSTS_JS_PATH` | Ruta de salida de `posts.js` | No se genera |
| `LANDING_JS_PATH` | Ruta de salida de `landing-data.js` | No se genera |
| `PIPELINE_WEBHOOK_URL` | URL que recibe cambios de contenido | No se usa |
| `PIPELINE_TIMEOUT_SEC` | Tiempo máximo de espera del webhook | `10` |
| `CORS_ORIGINS` | Orígenes permitidos separados por comas | `*` |
| `IMAGES_DIR` | Carpeta donde se guardan las imágenes | No disponible |
| `IMAGES_URL_PREFIX` | Prefijo público de las imágenes | `/images` |

## Panel de administración

Abre http://localhost:8000/admin/ para administrar el proyecto.

### Blog

- Buscar, filtrar y clasificar artículos
- Crear borradores
- Publicar y despublicar contenido
- Editar artículos existentes
- Gestionar categorías
- Vista previa en tiempo real

### Landing

- Administrar proyectos
- Crear y ordenar eventos
- Gestionar certificaciones
- Mostrar u ocultar elementos
- Filtrar contenido por sitio
- Subir imágenes

### Sitios

- Crear blogs y landing pages
- Configurar el archivo JavaScript que generará el CMS
- Eliminar sitios y todo su contenido asociado

### Métricas

La sección Métricas ofrece:

- Visitas y visitantes únicos
- Tiempo medio y tasa de rebote
- Contenido más visto
- Fuentes de tráfico
- Dispositivos y navegadores
- Visitantes en tiempo real
- Exportación diaria a CSV

Los sitios estánticos deben incluir el script de seguimiento:

```html
<script src="http://localhost:8000/track/analytics.js" data-site="blog"></script>
```

Para una landing, usa `data-site="landing"`.

## API

### Blog

| Método | Ruta | Acción |
|---|---|---|
| `POST` | `/api/v1/articles` | Crear artículo o borrador |
| `GET` | `/api/v1/articles` | Listar artículos |
| `GET` | `/api/v1/articles/{article_id}` | Obtener un artículo |
| `PUT` | `/api/v1/articles/{article_id}` | Actualizar artículo |
| `POST` | `/api/v1/articles/{article_id}/publish` | Publicar artículo |
| `POST` | `/api/v1/articles/{article_id}/unpublish` | Despublicar artículo |
| `DELETE` | `/api/v1/articles/{article_id}?confirm=true` | Eliminar artículo |
| `GET` | `/api/v1/categories` | Listar categorías |

### Landing

Tipos disponibles: `projects`, `events` y `certifications`.

| Método | Ruta | Acción |
|---|---|---|
| `POST` | `/api/v1/landing/{tipo}` | Crear elemento |
| `GET` | `/api/v1/landing/{tipo}` | Listar elementos |
| `GET` | `/api/v1/landing/{tipo}/{id}` | Obtener elemento |
| `PUT` | `/api/v1/landing/{tipo}/{id}` | Actualizar elemento |
| `PATCH` | `/api/v1/landing/{tipo}/{id}/visibility` | Cambiar visibilidad |
| `DELETE` | `/api/v1/landing/{tipo}/{id}?confirm=true` | Eliminar elemento |

### Sitios

| Método | Ruta | Acción |
|---|---|---|
| `POST` | `/api/v1/sites` | Crear sitio |
| `GET` | `/api/v1/sites` | Listar sitios |
| `GET` | `/api/v1/sites/{site_id}` | Obtener sitio |
| `PUT` | `/api/v1/sites/{site_id}` | Actualizar sitio |
| `DELETE` | `/api/v1/sites/{site_id}?confirm=true` | Eliminar sitio |

### Métricas

| Método | Ruta | Acción |
|---|---|---|
| `POST` | `/api/v1/analytics/collect` | Recibir eventos |
| `GET` | `/api/v1/analytics/overview` | Obtener resumen |
| `GET` | `/api/v1/analytics/realtime` | Obtener actividad en tiempo real |
| `GET` | `/api/v1/analytics/content/{content_id}` | Obtener detalle de contenido |
| `GET` | `/api/v1/analytics/export.csv` | Exportar datos diarios |

## Pruebas

```bash
python -m pytest -q
```

## Seguridad

Esta versión no incluye autenticación ni autorización para el panel administrativo. Úsala únicamente en tu equipo local y no publiques la API en Internet sin añadir protección.

## Licencia

Pendiente de definir una licencia para este proyecto.

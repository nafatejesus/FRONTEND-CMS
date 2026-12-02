# blog-cms-api

API única del CMS de tu blog **y** tu landing (FastAPI + SQLite). Un solo servidor, una sola base de datos y dos módulos:

| Módulo | Archivo | Administra |
|---|---|---|
| Blog | `app/api/v1/blog.py` | Artículos (crear, editar, publicar, despublicar, eliminar) y categorías |
| Landing | `app/api/v1/landing.py` | Proyectos, eventos y certificaciones |
| Sitios | `app/api/v1/sites.py` | Blogs y landings administrados por el CMS |
| Imágenes | `app/api/v1/images.py` | Subida de imágenes para la landing |

El CMS **no sirve contenido a los visitantes**: administra el contenido y regenera los archivos de datos de tus sitios
(`posts.js` para el blog y `landing-data.js` para la landing). Incluye un **panel web** para administrarlos sin usar Swagger:
con la API encendida, abre http://localhost:8000/admin/

## 1. Instalación (una sola vez)

Requisito: Python 3.10 o superior (`python --version`). En Windows, al instalarlo, marca "Add Python to PATH".

Desde la terminal de VS Code, con la carpeta del proyecto abierta:

```
python -m venv .venv
.venv\Scripts\Activate.ps1        # Windows PowerShell. En CMD: .venv\Scripts\activate
source .venv/bin/activate         # Linux / macOS
python -m pip install -r requirements.txt
python seed.py                    # carga el contenido actual de tu blog y tu landing (se puede repetir sin duplicar)
```

Si PowerShell dice que la ejecución de scripts está deshabilitada:
`Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` y repite el paso de activar.
Sabes que el entorno está activo cuando la línea de la terminal empieza con `(.venv)`.

**Alternativa sin pasos manuales:** `iniciar-cms.bat` (Windows) o `iniciar-cms.sh` (Linux / macOS) hacen todo esto por ti
con doble clic, incluida la creación del `.env` la primera vez.

## 2. Conectarla con tus sitios (archivo `.env`)

1. Copia `.env.example` con el nombre `.env`.
2. Escribe las rutas de tu computadora, una por línea y entre comillas simples:

```
BLOG_DB_PATH='C:\Users\Tu\Documents\blog-cms-api\blog_cms.db'
POSTS_JS_PATH='C:\Users\Tu\Documents\Blog\posts.js'
LANDING_JS_PATH='C:\Users\Tu\Documents\Landing-Page\landing-data.js'
```

3. Comprueba que se leyeron bien (debe imprimir tus tres rutas):

```
python -c "from app import config; print(config.db_path()); print(config.posts_js_path()); print(config.landing_js_path())"
```

**Haz una copia de tu `posts.js` antes**: el CMS lo sobrescribe en cada cambio de un artículo publicado.
Cada módulo regenera solo su archivo. Lo oculto o en borrador nunca aparece en los archivos generados.
El `.env` se lee al iniciar: si lo cambias, reinicia la API (`--reload` solo vigila los archivos `.py`).

Una variable definida en la terminal (`$env:POSTS_JS_PATH="..."`) tiene prioridad sobre el `.env`.

| Variable | Para qué sirve | Por defecto |
|---|---|---|
| `BLOG_DB_PATH` | Ruta del archivo SQLite | `blog_cms.db` |
| `POSTS_JS_PATH` | Dónde escribir el `posts.js` del blog | no se genera |
| `LANDING_JS_PATH` | Dónde escribir el `landing-data.js` de la landing | no se genera |
| `PIPELINE_WEBHOOK_URL` | URL a la que avisar de cada cambio (`{"event":"content_changed","module":"blog"\|"landing"}`) | no se avisa |
| `PIPELINE_TIMEOUT_SEC` | Espera máxima del aviso; si se excede, responde 202 y reintenta en segundo plano | `10` |
| `CORS_ORIGINS` | Orígenes permitidos para el panel (separados por coma) | `*` |
| `IMAGES_DIR` | Carpeta absoluta donde se guardan las imágenes subidas (p. ej. la carpeta `assets` de tu landing). Si no se define, la subida de imágenes no está disponible. | no se suben imágenes |
| `IMAGES_URL_PREFIX` | Prefijo de URL bajo el cual el CMS sirve las imágenes subidas (vista previa en el panel). | `/images` |

### Regenerar los archivos a mano

Si los archivos de tus sitios quedaron desactualizados (por ejemplo, antes de configurar el `.env`), con el entorno activo:

```
python -c "from app import config, pipeline; from app.db import connect; c=connect(); pipeline.write_posts_js(c, config.posts_js_path()); pipeline.write_landing_js(c, config.landing_js_path()); c.close(); print('listo')"
```

### Formato de `landing-data.js`

```js
const LANDING = {
  "proyectos":       [ { "titulo", "descripcion", "tecnologias": [...] } ],
  "eventos":         [ { "etiqueta", "titulo", "descripcion", "imagen", "alt" } ],
  "certificaciones": [ { "nombre", "institucion", "anio" } ]
};
```

Los elementos salen en el orden de `position` (menor primero). Para que la landing los dibuje necesita
`landing-render.js` y un `index.html` que lea `LANDING` (ver el paquete `landing-cambios`).

## 3. Ejecutar (cada vez que vuelvas)

Al cerrar VS Code o la terminal se apaga el servidor; el entorno `.venv` y tus datos no se borran.

1. Abre la carpeta del proyecto y una terminal nueva.
2. Si la línea no empieza con `(.venv)`, actívalo de nuevo (la línea `Activate.ps1` de la sección 1).
3. Inicia la API:

```
python -m uvicorn app.main:app --reload
```

- Panel del CMS: http://localhost:8000/admin/
- Documentación interactiva (Swagger): http://localhost:8000/docs
- Estado del servicio: http://localhost:8000/health
- Para apagarla: `Ctrl + C`.
- Tus datos viven en `blog_cms.db`. Cópialo de vez en cuando como respaldo.

## 4. Panel de administración

Con la API encendida, abre **http://localhost:8000/admin/** (también te lleva ahí http://localhost:8000/).
Es HTML + CSS + JavaScript puro, sin instalar nada más; vive en `app/static/admin/`.

**Blog**
- Lista de artículos con búsqueda por título, filtro por categoría y por estado.
- **+ Nuevo artículo**: *Guardar borrador* o *Guardar y publicar*.
- Por fila: **Editar**, **Publicar / Despublicar** y **Eliminar** (con ventana de confirmación).
- Al editar un artículo ya publicado, el slug se bloquea (su dirección no debe cambiar).

**Landing** (pestañas Proyectos, Eventos y Certificaciones)
- Lista con el interruptor **Visible** para mostrar u ocultar sin borrar, y el **Orden** de aparición.
- Filtro por sitio para ver solo el contenido de una landing concreta.
- Formularios con etiquetas de tecnologías (Enter para agregar) y validaciones.
- En eventos, el campo **Imagen** permite arrastrar o elegir un archivo (JPG, PNG o WEBP, máx. 5 MB). Se sube a
  `IMAGES_DIR` y se guarda la ruta relativa en el elemento; requiere `IMAGES_DIR` en el `.env`.

**Sitios**
- Lista de blogs y landings con su tipo y ruta de salida; **+ Nuevo sitio** para crear uno.
- Cada sitio tiene nombre, tipo (`blog` o `landing`) y `output_path` (archivo `.js` que el CMS regenera).
- **Eliminar** un sitio pide confirmación y advierte de que también borra todos sus artículos y elementos de landing.

**Vista previa en vivo:** al llenar el formulario de un artículo o de un elemento de la landing, a la derecha aparece
cómo se verá en tu sitio. Se actualiza mientras escribes (incluidos los títulos `## `, el `código` entre acentos
graves y los saltos de línea del cuerpo del artículo). Es aproximada: el CSS real de tus sitios no lo sirve el CMS,
así que los colores y tipografías pueden variar. En pantallas angostas la vista previa se coloca debajo del formulario.

**Tema claro/oscuro:** el botón al pie de la barra lateral alterna el tema del panel y lo recuerda en este navegador.
La primera vez sigue la preferencia del sistema operativo.

**Avisos:** si la ruta `POSTS_JS_PATH` o `LANDING_JS_PATH` no está en tu `.env`, el panel muestra una franja amarilla:
los cambios quedan en la base de datos pero tu sitio no se actualiza. Si la API tarda en avisar al pipeline, el panel
lo indica y la API reintenta sola.

**Borradores automáticos:** mientras llenas un formulario (artículo, proyecto, evento o certificación), el panel guarda
lo escrito en tu navegador. Si se recarga la página, se cierra la pestaña o se cae la conexión, al volver aparece una
franja azul con lo que ya tenías y la opción **Descartar borrador**. El borrador se elimina solo al guardar en el
servidor. Se conserva hasta 30 días y no se comparte entre navegadores ni computadoras (vive en `localStorage`).

**Límites de esta versión:** no hay inicio de sesión (úsalo solo en tu computadora).

## 5. Métricas (estilo YouTube Studio)

El panel tiene una sección **Métricas** (`http://localhost:8000/admin/#/metricas`) con datos del blog y de la landing:
visitas, visitantes únicos, tiempo medio, tasa de rebote, vistas de contenido, CTR, gráfica por día, contenido más visto,
categorías o tipos, páginas, fuentes de tráfico, dispositivos, navegadores y visitantes en tiempo real. Puedes filtrar por
sitio y por periodo (últimas 24 h, 7, 14, 28, 90 días o un año) y exportar el detalle diario a CSV.

En **Contenido más visto** puedes buscar por título o categoría y elegir cuántos elementos mostrar. La tarjeta
**Fuentes de tráfico** se puede ver como barras o como dona (con su leyenda); la elección se conserva mientras navegas.

Como los sitios son estáticos, el CMS no puede contar visitas por sí solo: el blog y la landing incluyen un script de
seguimiento que envía los eventos a la API. **Solo se registran visitas mientras el CMS esté encendido.**

### Instalar el script en tus sitios

Ya está incluido en el `index.html` del blog y de la landing de este proyecto. Si usas otra copia, agrega antes de
`</body>` (el atributo `data-site` indica qué sitio se está midiendo):

```html
<script src="http://localhost:8000/track/analytics.js" data-site="blog"></script>
```

En la landing usa `data-site="landing"`. El script funciona servido con Live Server o cualquier servidor local
(no lo abras con `file://`). Si el CMS está en otro puerto u origen, agrega `data-api="http://localhost:PUERTO"`.

El script mide automáticamente:

| Qué | Cómo |
|---|---|
| `pageview` | una por carga de página; de ahí salen visitas, fuentes y dispositivos |
| `impression` | tarjetas de artículo del blog que se ven al menos a la mitad (base del CTR) |
| `content_view` | artículo abierto en el blog; tarjetas y secciones visibles en la landing |
| `click` | clics en enlaces, con su texto |
| `heartbeat` | cada 15 s mientras la pestaña está visible; suma tiempo y profundidad de scroll |

El blog avisa al abrir y cerrar el lector (`CMSMetrics.contentView` y `contentLeave`), y ambos sitios avisan al pintar
contenido nuevo (`CMSMetrics.refresh`). Para marcar elementos desde tu HTML:

```html
<article data-metric-impression data-metric-id="mi-articulo" data-metric-title="Título" data-metric-category="CSS">
<section data-metric-section data-metric-id="seccion:proyectos" data-metric-title="Proyectos" data-metric-category="Sección">
```

`data-metric-impression` cuenta una impresión; `data-metric-card` y `data-metric-section` cuentan una vista de contenido.

### Qué significa cada número

- **Visitas:** cargas de página. **Visitantes únicos:** identificadores anónimos distintos en el periodo.
- **Tiempo medio por visita:** segundos activos (solo con la pestaña visible) entre sesiones.
- **Tasa de rebote:** sesiones con una sola visita, sin abrir contenido y con menos de 10 s.
- **Vistas de contenido:** artículos abiertos en el blog y tarjetas/secciones vistas en la landing.
- **CTR:** vistas de contenido ÷ impresiones (en la landing se muestra "Vistas por visita", porque no hay impresiones).
- **Tiempo real:** visitantes con actividad en los últimos 5 minutos (se refresca cada 20 s).

### Privacidad

No se guardan direcciones IP ni el user-agent completo. El navegador genera un identificador aleatorio de visitante
(`localStorage`) y de sesión (`sessionStorage`, se renueva tras 30 min de inactividad); del user-agent solo se derivan
dispositivo, navegador y sistema operativo. La fuente de tráfico se deduce del referrer. Los eventos se borran solos a
los 400 días.

### Endpoints de métricas (`/api/v1/analytics`)

| Método y ruta | Acción | Respuesta |
|---|---|---|
| `POST /collect` | Recibir un lote de eventos del script | 204 |
| `GET /overview?site=all\|blog\|landing&days=28` | Todo lo que muestra el panel | 200 |
| `GET /realtime?site=...&minutes=5` | Visitantes y contenido de los últimos minutos | 200 |
| `GET /content/{content_id}?site=...&days=28` | Detalle de un artículo o tarjeta | 200 |
| `GET /export.csv?site=...&days=28` | Serie diaria en CSV | 200 |

## 6. Endpoints

### Blog (`/api/v1`)

| Método y ruta | Acción en el CMS | Respuesta |
|---|---|---|
| `POST /articles` | Guardar borrador (nuevo) | 201 |
| `GET /articles` | Lista (`?q`, `?category`, `?status`, `?cursor`, `?limit`) | 200 |
| `GET /articles/{article_id}` | Abrir "Editar" | 200 |
| `PUT /articles/{article_id}` | Guardar cambios | 200 / 202 |
| `POST /articles/{article_id}/publish` | Publicar | 200 / 202 |
| `POST /articles/{article_id}/unpublish` | Quitar del blog (vuelve a BORRADOR) | 200 / 202 |
| `DELETE /articles/{article_id}?confirm=true` | Eliminar, tras la confirmación | 204 |
| `GET /categories` | Lista de categorías | 200 |
| `GET /published-snapshot` | Lo consume el pipeline | 200 |

El `article_id` es el código largo (como `01a18578-9ae6-...`), no el `slug`.
Para eliminar hay que enviar `confirm=true`; si no, responde 422. Al borrar bien, la respuesta es 204 y no trae texto.

### Landing (`/api/v1/landing`): mismas 6 rutas para cada tipo

Tipos: `projects`, `events`, `certifications`.

| Método y ruta | Acción en el CMS | Respuesta |
|---|---|---|
| `POST /{tipo}` | Nuevo elemento | 201 / 202 |
| `GET /{tipo}` | Lista (`?visible=true\|false`, `?site_id=...`) | 200 |
| `GET /{tipo}/{id}` | Abrir "Editar" | 200 |
| `PUT /{tipo}/{id}` | Guardar cambios | 200 / 202 |
| `PATCH /{tipo}/{id}/visibility` | Mostrar u ocultar (`{"visible": false}`) | 200 / 202 |
| `DELETE /{tipo}/{id}?confirm=true` | Eliminar, tras la confirmación | 204 |
| `GET /published-snapshot` | Todo lo visible, para el pipeline | 200 |

Campos de cada tipo:

| Tipo | Campos | Reglas |
|---|---|---|
| `projects` | `title`, `description`, `technologies` (lista) | descripción de 20 a 400 caracteres; 1 a 10 tecnologías |
| `events` | `tag`, `title`, `description`, `image`, `alt_text` | `image` es una ruta relativa como `assets/expo.jpg` (jpg, png o webp, sin `..`); el texto alternativo es obligatorio |
| `certifications` | `name`, `institution`, `year` | año entre 1990 y 2100 |

Todos aceptan además `visible` (por defecto `true`) y `position` (si se omite, va al final).
Las imágenes se suben con `POST /api/v1/images/upload` (requiere `IMAGES_DIR` en `.env`). El endpoint devuelve la ruta relativa para guardar en el campo `image`.

### Sitios (`/api/v1/sites`)

| Método y ruta | Acción en el CMS | Respuesta |
|---|---|---|
| `POST /sites` | Crear sitio | 201 |
| `GET /sites` | Listar sitios | 200 |
| `GET /sites/{site_id}` | Abrir "Editar" | 200 |
| `PUT /sites/{site_id}` | Guardar cambios | 200 |
| `DELETE /sites/{site_id}?confirm=true` | Eliminar el sitio y todo su contenido | 204 |

Campos de un sitio: `name`, `type` (`blog` o `landing`) y `output_path` (ruta del archivo `.js` que se regenera).
Los elementos de landing aceptan `site_id` para asignarlos a una landing concreta; si se omite, usan el sitio `default`.
El blog del panel administra un solo sitio porque la API de artículos todavía no expone `site_id`.

Reglas del blog: `slug` único (409), se genera desde el título si no lo envías, es inmutable tras la primera
publicación, y `published_at` no cambia al republicar. Los `POST` de crear, publicar y despublicar aceptan la cabecera
`Idempotency-Key` (repetir la misma clave durante 24 h devuelve la misma respuesta).

## 7. Probar con HTTPie

```
python -m pip install httpie
python -m httpie POST localhost:8000/api/v1/landing/certifications name="Curso de Python" institution=Coursera year:=2026
python -m httpie localhost:8000/api/v1/landing/certifications
```

En PowerShell, las direcciones con `?` van entre comillas:
`python -m httpie DELETE "localhost:8000/api/v1/articles/ID?confirm=true"`

## 8. Pruebas automáticas

```
python -m pytest -q
```

## Fuera de alcance de esta versión

Autenticación del administrador y las secciones fijas de la landing (Sobre mí, lenguajes y contacto).
Mientras no haya autenticación, no publiques esta API en internet.
#   F R O N T E N D - C M S  
 
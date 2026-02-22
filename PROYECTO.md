# RetellOps — Análisis Completo del Proyecto

## ¿Qué es este proyecto?

**RetellOps Campaign Manager** es una aplicación web full-stack para gestionar campañas de llamadas telefónicas automatizadas con IA.

- El frontend está construido en **React + Vite**
- El backend corre sobre **Supabase Edge Functions** (Deno/TypeScript)
- Las llamadas de voz las ejecuta **Retell AI** (agentes de voz IA)
- La base de datos es **PostgreSQL** vía Supabase

El sistema permite crear campañas, subir listas de contactos vía CSV, asignar un agente de voz IA, definir horarios de llamado, y ejecutar las llamadas de forma automática. Registra conversaciones, resultados y estadísticas.

---

## Stack tecnológico

| Capa | Tecnología |
|------|-----------|
| Frontend | React 19, Vite 7, inline CSS |
| Backend | Supabase Edge Functions (Deno) |
| Base de datos | PostgreSQL (Supabase) |
| IA de voz | Retell AI API |
| Tipografías | DM Sans, DM Mono (Google Fonts) |

---

## Variables de entorno requeridas

### Frontend (`/.env`)
```
VITE_SUPABASE_URL=https://xxxx.supabase.co
VITE_SUPABASE_ANON_KEY=eyJ...
```

### Backend (Supabase Secrets)
```
RETELL_API_KEY=key_...
SUPABASE_URL=https://xxxx.supabase.co
SUPABASE_SERVICE_ROLE_KEY=eyJ...
```

---

## Estructura del proyecto

```
contactadora-ia/
├── index.html                      # Entry HTML (título: RetellOps)
├── vite.config.js                  # Configuración Vite + React plugin
├── package.json                    # React 19, Vite 7
├── RetellOps-enterprise.jsx        # Versión monolítica original (DEPRECATED)
│
├── src/
│   ├── main.jsx                    # Entry React (StrictMode)
│   ├── App.jsx                     # Shell principal, routing, estado global
│   ├── api/
│   │   └── supabase.js             # callEdge() — cliente para Edge Functions
│   ├── constants/
│   │   └── index.js                # STATUS map, DAYS_SHORT, DAYS_FULL
│   ├── utils/
│   │   ├── index.js
│   │   └── csv.js                  # Parseador CSV
│   └── components/
│       ├── ui/                     # Componentes base
│       │   ├── Ico.jsx             # Librería de íconos SVG (22 íconos)
│       │   ├── Btn.jsx             # Botón con variantes (primary/secondary/ghost/danger)
│       │   ├── Card.jsx            # Contenedor con sombra
│       │   ├── Modal.jsx           # Dialog overlay con blur
│       │   ├── Toast.jsx           # Notificaciones (success/error/info)
│       │   ├── Input.jsx           # Input con focus blue border
│       │   ├── Select.jsx          # Dropdown select
│       │   ├── Label.jsx           # Label de formulario
│       │   └── Badge.jsx           # Badge de estado de campaña
│       ├── layout/
│       │   ├── Sidebar.jsx         # Navegación lateral fija (dark theme)
│       │   └── Topbar.jsx          # Header contextual con acciones
│       ├── campaigns/
│       │   ├── CampaignCard.jsx    # Card de campaña con acciones
│       │   ├── CreateWizard.jsx    # Wizard 4 pasos para crear campaña
│       │   ├── StepBar.jsx         # Barra de progreso del wizard
│       │   ├── CSVTable.jsx        # Preview de CSV (primeras 7 filas)
│       │   └── SchedulePicker.jsx  # Selector de horario y velocidad
│       ├── views/
│       │   ├── CampaignsView.jsx   # Vista tabla de campañas con filtros
│       │   ├── ContactsView.jsx    # Vista paginada de contactos
│       │   ├── AgentsView.jsx      # Vista grid de agentes Retell
│       │   └── SchedulesView.jsx   # Calendario semanal interactivo
│       └── settings/
│           └── SettingsModal.jsx   # Modal de configuración Supabase credentials
│
└── supabase/
    ├── schema.sql                  # Esquema completo de la DB
    └── functions/
        ├── retell-agents/          # CRUD de agentes Retell
        ├── create-campaign/        # Crear campaña + insertar contactos
        ├── campaign-action/        # start/pause/resume/finish/delete
        ├── get-campaigns/          # Listar campañas con estadísticas
        ├── enqueue-calls/          # Encolar llamadas elegibles
        ├── execute-queued-calls/   # Ejecutar llamadas via Retell API
        ├── phone-numbers/          # CRUD de números telefónicos
        └── retell-webhook/         # Webhook para eventos de Retell
```

---

## Base de datos — Esquema

### Tipos enumerados
```sql
campaign_state:  creada | activa | pausada | finalizada
contact_status:  pendiente | contactado | agotado | exitoso
call_status:     ended | error | ongoing
call_result:     successful | unsuccessful | unknown
```

### Tablas

#### `agents`
Agentes de voz importados desde Retell AI.

| Columna | Tipo | Descripción |
|---------|------|-------------|
| id | UUID PK | ID interno |
| retell_agent_id | TEXT UNIQUE | ID en Retell |
| name | TEXT | Nombre del agente |
| voice_id | TEXT | Voz configurada |
| imported_at | TIMESTAMPTZ | Fecha de importación |
| deleted | BOOL | Soft delete |

#### `phone_numbers`
Números telefónicos disponibles en Retell.

| Columna | Tipo | Descripción |
|---------|------|-------------|
| id | UUID PK | ID interno |
| retell_phone_number | TEXT UNIQUE | Número en Retell |
| pretty | TEXT | Número formateado |
| nickname | TEXT | Alias |
| imported_at | TIMESTAMPTZ | Fecha de importación |
| deleted | BOOL | Soft delete |

#### `campaigns`
Campañas de llamadas.

| Columna | Tipo | Descripción |
|---------|------|-------------|
| id | UUID PK | ID interno |
| name | TEXT | Nombre de la campaña |
| description | TEXT | Descripción opcional |
| agent_id | UUID FK | Agente asignado |
| from_numbers | UUID[] | Números salientes |
| max_attempts | INT | Máximo de intentos por contacto (default 3) |
| retry_interval_minutes | INT | Minutos entre reintentos (default 60) |
| active_weekdays | INT[] | Días activos (0=Lun, 6=Dom) |
| start_hour | INT | Hora de inicio (ej: 9) |
| end_hour | INT | Hora de fin (ej: 18) |
| max_calls_per_minute | INT | Velocidad de llamado (default 5) |
| state | campaign_state | Estado actual |
| created_at | TIMESTAMPTZ | Fecha de creación |

#### `campaign_contacts`
Contactos individuales de cada campaña.

| Columna | Tipo | Descripción |
|---------|------|-------------|
| id | UUID PK | ID interno |
| campaign_id | UUID FK | Campaña asociada |
| phone | TEXT | Teléfono del contacto |
| name | TEXT | Nombre del contacto |
| dynamic_vars | JSONB | Variables dinámicas para el agente |
| attempts | INT | Intentos realizados |
| last_attempt | TIMESTAMPTZ | Último intento |
| status | contact_status | Estado del contacto |
| last_call_id | UUID FK | Última llamada |
| created_at | TIMESTAMPTZ | Fecha de creación |

**Índices:** `(campaign_id, status)`, `(campaign_id, attempts)`

#### `call_queue`
Cola de llamadas pendientes a ejecutar.

| Columna | Tipo | Descripción |
|---------|------|-------------|
| id | UUID PK | ID interno |
| campaign_id | UUID FK | Campaña |
| contact_id | UUID FK | Contacto |
| agent_id | TEXT | ID agente Retell |
| phone_number | TEXT | Número destino |
| from_number | TEXT | Número origen |
| dynamic_vars | JSONB | Variables para el agente |
| scheduled_at | TIMESTAMPTZ | Cuándo ejecutar |
| status | TEXT | queued / completed / failed |
| attempts | INT | Intentos de encolado |
| last_attempt_at | TIMESTAMPTZ | Último intento |
| retell_call_id | TEXT | ID de llamada en Retell |
| error_message | TEXT | Error si falló |
| created_at | TIMESTAMPTZ | Fecha de creación |

**Índices:** `(status, scheduled_at)`, `(campaign_id)`

#### `conversations`
Historial completo de llamadas realizadas.

| Columna | Tipo | Descripción |
|---------|------|-------------|
| id | UUID PK | ID interno |
| retell_call_id | TEXT UNIQUE | ID de llamada en Retell |
| agent_id | TEXT | Agente usado |
| campaign_id | UUID FK | Campaña |
| contact_id | UUID FK | Contacto |
| started_at | TIMESTAMPTZ | Inicio |
| ended_at | TIMESTAMPTZ | Fin |
| duration_ms | INT | Duración en ms |
| status | call_status | Estado |
| result | call_result | Resultado |
| disconnection_reason | TEXT | Razón de corte |
| from_number | TEXT | Número origen |
| to_number | TEXT | Número destino |
| cost_total | NUMERIC | Costo de la llamada |
| recording_url | TEXT | URL de grabación |
| transcript | TEXT | Transcripción |
| summary | TEXT | Resumen IA |
| analysis_json | JSONB | Análisis completo |
| dynamic_vars | JSONB | Variables usadas |
| created_at | TIMESTAMPTZ | Fecha |

**Índices:** `(campaign_id)`, `(contact_id)`

### Función RPC
```sql
get_campaign_stats(p_campaign_ids UUID[])
```
Retorna por campaña: total contactos, pendientes, contactados, exitosos, agotados, total llamadas, llamadas exitosas.

---

## Edge Functions

### `retell-agents`
Maneja la sincronización de agentes de voz con Retell.

| Acción | Descripción |
|--------|-------------|
| `local` | Lista agentes ya importados en la DB |
| `list` | Trae agentes desde la API de Retell |
| `import` | Guarda agentes seleccionados en la DB (upsert) |
| `get` | Obtiene detalles de un agente + variables dinámicas (`{{variable}}`) |

### `create-campaign`
Crea una campaña nueva con sus contactos.

**Input:** `name`, `agentRetellId`, `schedule`, `contacts[]`, `startMode`, `maxAttempts`, `retryIntervalMinutes`, `fromNumberIds`, `description`

**Lógica:**
1. Valida campos requeridos
2. Busca el agente por `retell_agent_id`
3. Crea el registro de campaña
4. Inserta contactos en batches de 100
5. Guarda variables dinámicas en JSONB

**Output:** datos de campaña + cantidad de contactos insertados

### `campaign-action`
Gestiona el ciclo de vida de una campaña.

| Acción | Transición de estado | Efecto extra |
|--------|---------------------|--------------|
| `start` | creada → activa | Dispara `enqueue-calls` |
| `pause` | activa → pausada | — |
| `resume` | pausada → activa | Dispara `enqueue-calls` |
| `finish` | cualquiera → finalizada | Cancela llamadas en cola |
| `delete` | — | Elimina campaña y registros relacionados (CASCADE) |

### `get-campaigns`
Obtiene campañas con estadísticas para el frontend.

**Lógica:**
1. Selecciona campañas con datos del agente
2. Llama a RPC `get_campaign_stats`
3. Mapea estados DB → UI:
   - `creada` → `draft`
   - `activa` → `active`
   - `pausada` → `paused`
   - `finalizada` → `completed`

### `enqueue-calls`
Selecciona contactos elegibles y los encola para llamar.

**Lógica:**
1. Obtiene campañas activas
2. Valida fecha/hora actual (timezone: Buenos Aires UTC-3)
3. Verifica día de la semana y ventana horaria configurada
4. Filtra contactos por `max_attempts` y `status`
5. Crea registros en `call_queue`
6. Respeta límite `max_calls_per_minute`
7. Dispara `execute-queued-calls`

### `execute-queued-calls`
Ejecuta las llamadas encoladas vía la API de Retell.

**Lógica:**
1. Verifica límites de concurrencia de Retell
2. Lee llamadas con `status='queued'` y `scheduled_at <= now`
3. Respeta slots disponibles
4. Hace POST a la API de Retell por cada llamada
5. Crea registros en `conversations`
6. Actualiza `call_queue` a `completed` o `failed`

### `phone-numbers`
Gestiona números telefónicos disponibles en Retell.

| Acción | Descripción |
|--------|-------------|
| `local` | Lista números importados en la DB |
| `list` | Trae números desde la API de Retell |
| `import` | Guarda números seleccionados en la DB |

### `retell-webhook`
Procesa eventos de webhook enviados por Retell.

| Evento | Acción |
|--------|--------|
| `call_ended` | Actualiza conversación con duración, costo, grabación, razón de corte |
| `call_analyzed` | Actualiza con transcripción, resumen, análisis |

**Criterios de llamada exitosa:**
- Duración > 25 segundos
- Razón de corte: `user_hangup` o `agent_hangup`
- No es buzón de voz
- Análisis marcado como exitoso
- Tiene transcripción

---

## Flujo completo de una campaña

```
1. Usuario crea campaña (CreateWizard)
   └── POST create-campaign → campaña en DB con estado "creada"

2. Usuario presiona "Iniciar"
   └── POST campaign-action { action: "start" }
       ├── Campaña → estado "activa"
       └── Dispara enqueue-calls

3. enqueue-calls (cron o trigger)
   ├── Verifica horario de Buenos Aires
   ├── Filtra contactos pendientes elegibles
   └── Inserta en call_queue

4. execute-queued-calls
   ├── Lee call_queue pendientes
   ├── Verifica concurrencia Retell
   ├── POST a Retell API → inicia llamada
   └── Crea registro en conversations

5. Retell llama al contacto
   └── Al terminar envía webhooks

6. retell-webhook (call_ended / call_analyzed)
   ├── Actualiza conversations con resultado
   ├── Evalúa si fue exitosa
   └── Actualiza status del contacto en campaign_contacts

7. El ciclo continúa hasta agotar contactos
   └── Usuario puede pausar, reanudar o finalizar en cualquier momento
```

---

## Vistas del frontend

### Dashboard
- 4 KPI cards: Total campañas, Activas, Total contactos, Llamadas realizadas
- Strip de agentes disponibles
- Grid de campañas con filtros por estado (tabs)
- CampaignCard con: nombre, agente, estado, barra de progreso, estadísticas, horario, botones de acción

### Campaigns View
- 4 KPI cards: Total, Activas, Pausadas, Programadas
- Búsqueda por nombre
- Filtro por estado
- Tabla expandible con detalles
- Botones de acción por fila

### Contacts View
- 4 KPI cards: Total, Contactados, Pendientes, Importados
- Búsqueda por nombre o teléfono
- Filtro por campaña
- Tabla paginada (50 por página)
- Indicadores de estado (Contactado/Pendiente)
- Import CSV

### Agents View
- 3 KPI cards: Total agentes, Campañas activas, Sin asignar
- Grid de cards de agentes con: avatar, nombre, ID, voice ID, stats, campañas asignadas
- Modal de detalle (solo lectura)
- Botón de sincronización con Retell

### Schedules View
- 4 KPI cards: Campañas programadas, Activas ahora, Horas/semana, Llamadas pico/hora
- Indicador live "En horario ahora"
- Grilla semanal interactiva (7 días × 15 horas: 07:00-21:00)
- Bloques de campañas con código de color
- Indicador de hora actual con precisión de minutos
- Lista de horarios con detalles
- Leyenda de campañas

---

## Componentes UI base

| Componente | Descripción |
|------------|-------------|
| `Ico` | 22 íconos SVG inline (phone, play, pause, plus, trash, refresh, settings, users, clock, flag, etc.) |
| `Btn` | Botón con variantes: primary, secondary, ghost, danger, warning, success. Soporta: loading, icon, disabled, sizes (sm/md/lg) |
| `Card` | Contenedor blanco con sombra y border-radius |
| `Modal` | Dialog con backdrop blur, header con X, contenido scrollable |
| `Toast` | Notificaciones fijas abajo-derecha. Tipos: success, error, info. Auto-dismiss 3.5s |
| `Input` | Input con foco azul y sombra |
| `Select` | Dropdown con mismo estilo que Input |
| `Label` | Label 12px bold gris |
| `Badge` | Pill de estado de campaña con dot de color |

---

## Paleta de colores

| Uso | Color |
|-----|-------|
| Primary (azul) | `#1e40af` |
| Success (verde) | `#10b981` |
| Warning (ámbar) | `#f59e0b` |
| Danger (rojo) | `#dc2626` |
| Dark (texto/bg) | `#0f172a` |
| Light (fondo) | `#f1f5f9` |
| Border | `#e2e8f0` |
| Text muted | `#94a3b8` |

---

## Estado actual del proyecto

| Área | Estado |
|------|--------|
| Componentes UI | ✅ Completo |
| Gestión de campañas | ✅ Completo |
| Vistas (Dashboard/Tablas) | ✅ Completo |
| Parseador CSV | ✅ Completo |
| Cliente API Supabase | ✅ Completo |
| Schema de base de datos | ✅ Completo |
| Edge Functions | ✅ Completo |
| Webhook handler | ✅ Completo |
| Variables de entorno | ⚠️ Requiere configuración |
| Deploy / CI | ⚠️ No configurado |

---

## Pendientes / posibles mejoras identificadas

- No hay archivo `.env.example` para onboarding
- No hay `README.md` con instrucciones de setup
- `RetellOps-enterprise.jsx` en la raíz es código legacy sin uso activo (puede eliminarse)
- No hay manejo de autenticación de usuarios (acceso abierto con anon key)
- Las Edge Functions no tienen rate limiting propio
- No hay tests (unit ni e2e)
- El `callEdge()` exporta `SUPABASE_URL` y `SUPABASE_ANON_KEY` al frontend (normal para Supabase, pero las credenciales viven en `.env`)
- El deploy de Edge Functions requiere Supabase CLI (`supabase functions deploy`)
- No hay manejo de números de teléfono en la UI del wizard (el campo `fromNumberIds` existe en la edge function pero el wizard no lo expone todavía)

---

*Generado el 2026-02-19*

# Voice Live — Documentación Técnica de Flujo Completo

## Índice

1. [Resumen del Sistema](#1-resumen-del-sistema)
2. [Arquitectura General](#2-arquitectura-general)
3. [Archivos del Proyecto](#3-archivos-del-proyecto)
4. [Configuración](#4-configuración)
5. [Endpoint WebSocket](#5-endpoint-websocket)
6. [Autenticación con Azure](#6-autenticación-con-azure)
7. [Conexión con Azure Voice Live](#7-conexión-con-azure-voice-live)
8. [Protocolo de Mensajes Frontend ↔ Backend](#8-protocolo-de-mensajes-frontend--backend)
9. [Mapeo de Eventos Azure → Frontend](#9-mapeo-de-eventos-azure--frontend)
10. [Flujo Completo de una Sesión](#10-flujo-completo-de-una-sesión)
11. [Turn Detection: azure_semantic_vad](#11-turn-detection-azure_semantic_vad)
12. [Animación Facial: Visemas y Blendshapes](#12-animación-facial-visemas-y-blendshapes)
13. [Multi-turno](#13-multi-turno)
14. [Manejo de Errores y Resiliencia](#14-manejo-de-errores-y-resiliencia)
15. [Observabilidad y Logs](#15-observabilidad-y-logs)
16. [Ejemplo de Integración Frontend](#16-ejemplo-de-integración-frontend)

---

## 1. Resumen del Sistema

Voice Live es un sistema de voz en tiempo real que funciona como **puente WebSocket bidireccional** entre un navegador web y **Azure Voice Live** (Azure AI Foundry). Permite:

- El usuario habla por micrófono → el audio llega a Azure → el agente IA genera una respuesta de voz.
- La voz sintetizada llega al navegador como audio PCM16 en streaming.
- Simultáneamente se reciben datos de **visemas** (posiciones de boca) o **blendshapes** (52 valores ARKit) para animar un avatar 3D con sincronización labial.
- El comportamiento del agente (personalidad, conocimiento, idioma, herramientas) se define íntegramente en **Azure AI Foundry** — el backend solo configura el canal de comunicación.

**Stack tecnológico:**
| Capa | Tecnología |
|------|-----------|
| Backend | .NET 8, ASP.NET Core, `System.Net.WebSockets` |
| Serialización | `System.Text.Json` (snake_case hacia Azure, camelCase hacia frontend) |
| Azure | Azure AI Foundry — Voice Live Realtime API (`/voice-live/realtime`) |
| Autenticación Azure | Microsoft Entra ID — `DefaultAzureCredential` (Managed Identity) |
| Audio | PCM16, 24 kHz, mono |
| Protocolo | JSON envelopes sobre WebSocket (`wss://`) |

---

## 2. Arquitectura General

```
┌────────────────────────────────────────────────────────────────────────────────────┐
│                              SESIÓN VOICE LIVE                                     │
│                                                                                    │
│  ┌──────────────┐   WebSocket (wss)   ┌─────────────────────┐   WebSocket (wss)   │
│  │              │ ◄─────────────────► │                     │ ◄─────────────────► │
│  │   Frontend   │  Protocolo interno  │   Backend (.NET 8)  │  Azure Realtime API │
│  │  (Browser)   │  JSON envelopes     │  AzureAgentsCtrl    │  Azure AI Foundry   │
│  │              │  camelCase          │  VoiceLiveWSH       │  /voice-live/       │
│  └──────────────┘                     │  AzureVoiceLive     │  realtime           │
│                                       │  Client             │                     │
│                                       └─────────────────────┘                     │
└────────────────────────────────────────────────────────────────────────────────────┘
```

### Flujo de datos simplificado

```
Frontend (micrófono)
	│
	│  input_audio_chunk { audioBase64: "..." }
	▼
Backend (VoiceLiveWebSocketHandler)
	│
	│  input_audio_buffer.append { audio: "..." }
	▼
Azure Voice Live (agente IA procesa, genera voz)
	│
	│  response.audio.delta          → audio_chunk      → Frontend reproduce audio
	│  response.animation_viseme.delta → viseme_chunk   → Frontend anima avatar
	│  response.output_text.delta    → transcript_delta → Frontend muestra texto
	│  response.done                 → response_done    → Frontend listo para turno siguiente
	▼
Frontend
```

### Tareas concurrentes dentro del backend

Una vez establecida la sesión, el handler lanza **dos tareas en paralelo**:

| Tarea | Descripción |
|-------|-------------|
| `ProcessClientMessagesAsync` | Lee mensajes del frontend → los traduce al formato Azure → los envía a Azure |
| `ProcessAzureEventsAsync` | Lee eventos de Azure → los mapea al protocolo del frontend → los envía al cliente |

Si cualquiera de las dos tareas termina (por error, cierre o cancelación), se cancela la otra y se inicia el **cierre limpio** de ambos sockets.

---

## 3. Archivos del Proyecto

| Archivo | Rol |
|---------|-----|
| `Manager.WebApi/Controllers/AzureAgentsController.cs` | Endpoint `GET /api/AzureAgents/voice-live`. Valida la solicitud WebSocket, acepta la conexión y delega en el handler. |
| `Manager.Application/VoiceLive/VoiceLiveWebSocketHandler.cs` | **Orquestador central.** Gestiona el ciclo de vida completo: conexión, reenvío bidireccional, mapeo de eventos, cierre limpio, contadores de observabilidad. |
| `Manager.Application/VoiceLive/AzureVoiceLiveClient.cs` | **Cliente WebSocket hacia Azure.** Construye la URL de conexión, obtiene el Bearer token con `DefaultAzureCredential`, envía `session.update`, y expone métodos `SendAsync` / `ReceiveAsync` / `CloseAsync`. |
| `Manager.Application/VoiceLive/AzureVoiceLiveOptions.cs` | POCO de configuración. Se vincula desde la sección `AzureVoiceLive` de `appsettings.json`. |
| `Manager.Application/VoiceLive/VoiceLiveJsonHelper.cs` | Helpers estáticos de serialización/deserialización JSON. CamelCase para el frontend, snake_case (via `JsonPropertyName`) para Azure. |
| `Manager.CORE/DTOs/VoiceLive/VoiceLiveClientMessage.cs` | DTOs de mensajes recibidos **del frontend** (`VoiceLiveClientMessage`, `InputAudioChunkData`, `VoiceLiveClientMessageTypes`). |
| `Manager.CORE/DTOs/VoiceLive/VoiceLiveServerMessage.cs` | DTOs de mensajes enviados **al frontend** (`VoiceLiveServerMessage`, `AudioChunkData`, `VisemeChunkData`, `BlendshapesChunkData`, `TranscriptDeltaData`, `VoiceLiveErrorData`, `VoiceLiveServerMessageTypes`). |
| `Manager.CORE/DTOs/VoiceLive/AzureVoiceLiveEvents.cs` | DTOs de eventos enviados **a Azure** (`AzureSessionUpdateEvent`, `AzureAudioAppendEvent`, `AzureAudioCommitEvent`, `AzureResponseCreateEvent`, `AzureResponseCancelEvent`) y constantes de eventos recibidos (`AzureVoiceLiveEventTypes`). |

---

## 4. Configuración

### appsettings.json — sección `AzureVoiceLive`

```json
"AzureVoiceLive": {
  "Endpoint": "wss://<foundry-resource>.services.ai.azure.com/voice-live/realtime",
  "ApiVersion": "2025-10-01",
  "ProjectName": "<nombre-del-proyecto-en-foundry>",
  "AgentName": "<nombre-del-agente-en-foundry>",
  "AgentVersion": "",
  "VoiceName": "es-ES-AbrilNeural",
  "VoiceType": "azure-standard",
  "InputAudioFormat": "pcm16",
  "OutputAudioFormat": "pcm16",
  "InputSampleRate": 24000
}
```

| Campo | Descripción |
|-------|-------------|
| `Endpoint` | URL base `wss://` del recurso Azure AI Foundry. El backend añade los query params automáticamente. |
| `ApiVersion` | Versión de la API de Azure Voice Live. |
| `ProjectName` | Nombre del proyecto en Azure AI Foundry (query param `agent-project-name`). |
| `AgentName` | Nombre del agente en Azure AI Foundry (query param `agent-id`). El prompt e instrucciones viven en el agente, no en el backend. |
| `AgentVersion` | Versión del agente (opcional). |
| `VoiceName` | Voz TTS de Azure. Para visemas usar voces `azure-standard` (ej: `es-ES-AbrilNeural`). |
| `VoiceType` | Tipo de voz: `azure-standard`, `azure-custom`, o vacío para voces OpenAI. |
| `InputAudioFormat` | Formato del audio de entrada. Valor actual: `pcm16`. |
| `OutputAudioFormat` | Formato del audio de salida. Valor actual: `pcm16`. |
| `InputSampleRate` | Sample rate en Hz. Valor actual: `24000`. |

### Registro de servicios (Program.cs / Startup)

```csharp
services.Configure<AzureVoiceLiveOptions>(
	configuration.GetSection(AzureVoiceLiveOptions.SectionName));

services.AddTransient<VoiceLiveWebSocketHandler>();

// Requerido para WebSockets
app.UseWebSockets();
```

---

## 5. Endpoint WebSocket

### `GET /api/AzureAgents/voice-live`

**Controlador:** `AzureAgentsController`

| Propiedad | Valor |
|-----------|-------|
| Ruta | `GET /api/AzureAgents/voice-live` |
| Autenticación | `[AllowAnonymous]` — el handshake WebSocket del navegador no soporta headers HTTP personalizados |
| Protocolo | WebSocket (`wss://` en producción) |
| Tipo de retorno | `Task` (void — la respuesta HTTP se convierte en una conexión WebSocket persistente) |

**Si la solicitud NO es WebSocket:**
```
HTTP 400 Bad Request
"This endpoint requires a WebSocket connection"
```

**Ejemplo de conexión desde JavaScript:**
```javascript
const ws = new WebSocket('wss://your-domain.com/api/AzureAgents/voice-live');
```

**Lógica del controlador:**
```
1. Verificar HttpContext.WebSockets.IsWebSocketRequest
   └─ Si NO → HTTP 400
2. AcceptWebSocketAsync() → obtiene la instancia WebSocket
3. Delegar en _voiceLiveHandler.HandleAsync(webSocket, HttpContext.RequestAborted)
4. Capturar excepciones no controladas → LogError
```

---

## 6. Autenticación con Azure

El backend **no usa API key**. Usa **Microsoft Entra ID** mediante `DefaultAzureCredential`:

```csharp
var credential = new DefaultAzureCredential();
var tokenResult = await credential.GetTokenAsync(
	new TokenRequestContext(new[] { "https://ai.azure.com/.default" }),
	cancellationToken);

_webSocket.Options.SetRequestHeader("Authorization", $"Bearer {tokenResult.Token}");
```

`DefaultAzureCredential` prueba en orden: variables de entorno, Managed Identity, Azure CLI, Visual Studio, etc. En producción se usa **Managed Identity** del App Service / Container. En desarrollo local se usa la cuenta autenticada en Azure CLI o Visual Studio.

> **Ventaja de seguridad:** La API key nunca se almacena en el backend ni se expone al frontend. El token tiene vida limitada y se renueva automáticamente.

### URL de conexión construida por el backend

```
wss://<resource>.services.ai.azure.com/voice-live/realtime
  ?api-version=2025-10-01
  &agent-id=<AgentName>
  &agent-project-name=<ProjectName>
```

---

## 7. Conexión con Azure Voice Live

### Proceso de inicialización (`ConnectAndConfigureAsync`)

```
1. BuildAzureUri()          → construye la URL con query params
2. DefaultAzureCredential   → obtiene Bearer token (scope: https://ai.azure.com/.default)
3. ConnectAsync(uri)        → handshake WebSocket con Azure
4. SendAsync(session.update)→ configura la sesión
```

### Evento `session.update` enviado a Azure

```json
{
  "type": "session.update",
  "session": {
	"modalities": ["text", "audio"],
	"voice": {
	  "name": "es-ES-AbrilNeural",
	  "type": "azure-standard"
	},
	"input_audio_format": "pcm16",
	"output_audio_format": "pcm16",
	"input_audio_transcription": {
	  "language": "es-ES",
	  "model": "azure-speech"
	},
	"turn_detection": {
	  "type": "azure_semantic_vad",
	  "threshold": 0.5,
	  "prefix_padding_ms": 300,
	  "silence_duration_ms": 800
	},
	"animation": {
	  "model_name": "default",
	  "outputs": ["viseme_id"]
	}
  }
}
```

> **Nota:** En modo agente, `instructions` no se envía en el `session.update`. El prompt del sistema, el modelo LLM y las herramientas del agente se configuran directamente en Azure AI Foundry.

---

## 8. Protocolo de Mensajes Frontend ↔ Backend

Todos los mensajes siguen el **envelope JSON**:

```json
{ "type": "<tipo>", "data": { ... } }
```

Serialización: **camelCase** en ambas direcciones.

---

### 8.1 Frontend → Backend (mensajes del cliente)

| `type` | Descripción | Campo `data` |
|--------|-------------|-------------|
| `start_session` | Solicita inicio de sesión. La sesión ya está activa al conectar; el backend responde con `session_updated`. | — |
| `input_audio_chunk` | Fragmento de audio PCM16 capturado del micrófono (en base64). | `{ "audioBase64": "<base64>" }` |
| `commit_audio` | Señal de fin de habla. Fuerza el procesamiento del buffer de audio acumulado en Azure. | — |
| `request_response` | Solicita a Azure que genere una respuesta. | — |
| `cancel_response` | Cancela la respuesta en curso. | — |
| `ping` | Keep-alive. El backend responde con `pong`. | — |

**Ejemplo — enviar audio del micrófono:**
```json
{
  "type": "input_audio_chunk",
  "data": {
	"audioBase64": "//uQxAAAAAAAAAAAAAAAAAAAAAAASZWJAAA..."
  }
}
```

**Ejemplo — solicitar respuesta (flujo manual):**
```json
{ "type": "commit_audio" }
{ "type": "request_response" }
```

---

### 8.2 Backend → Frontend (mensajes del servidor)

| `type` | Descripción | Campo `data` |
|--------|-------------|-------------|
| `session_started` | Sesión activa y lista para recibir audio. Se envía justo después de conectar. | `{ "message": "Connected to Azure Voice Live" }` |
| `session_updated` | Evento de sesión de Azure confirmado (`session.created` o `session.updated`). | `{ "eventType": "session.created" }` |
| `audio_chunk` | Fragmento de audio de respuesta de Azure (streaming, PCM16 base64). Reproducir en orden. | `{ "audioBase64": "<base64>" }` |
| `viseme_chunk` | Dato de visema para sincronización labial del avatar. | `{ "visemeId": 14, "audioOffset": 0.0 }` |
| `blendshapes_chunk` | Datos de blendshapes faciales ARKit (52 valores). Solo si se configura en `session.update`. | `{ "blendshapes": [...] }` |
| `transcript_delta` | Texto parcial de la transcripción de la respuesta (streaming). | `{ "text": "Hola, soy tu asistente..." }` |
| `response_done` | La respuesta del turno actual ha finalizado. El sistema está listo para el siguiente turno. | `{ "eventType": "response.done", "readyForNextTurn": true }` |
| `error` | Error durante la sesión con código identificador. | `{ "message": "...", "code": "<código>" }` |
| `pong` | Respuesta a un `ping` del cliente. | `{ "timestamp": 1773232092809 }` |
| `azure_event` | Evento informativo de Azure reenviado genéricamente para depuración. | `{ "eventType": "..." }` o `{ "eventType": "...", "raw": "{...}" }` |

**Ejemplo — recibir audio de respuesta:**
```json
{
  "type": "audio_chunk",
  "data": {
	"audioBase64": "SCEzGGsQOwkjAxf8PvWG8FPsd+hT5u3l..."
  }
}
```

**Ejemplo — recibir visema:**
```json
{
  "type": "viseme_chunk",
  "data": {
	"visemeId": 14,
	"audioOffset": 0.125
  }
}
```

**Ejemplo — turno completado:**
```json
{
  "type": "response_done",
  "data": {
	"eventType": "response.done",
	"readyForNextTurn": true
  }
}
```

---

## 9. Mapeo de Eventos Azure → Frontend

El método `MapAndForwardAzureEventAsync` recibe cada evento JSON de Azure y lo transforma:

| Evento recibido de Azure | Se reenvía como | Observaciones |
|--------------------------|-----------------|---------------|
| `session.created` | `session_updated` | Azure confirmó la creación de la sesión |
| `session.updated` | `session_updated` | Azure confirmó la actualización con `session.update` |
| `response.audio.delta` | `audio_chunk` | Audio PCM16 en base64. Incrementa `_audioChunksReceivedFromAzure` |
| `response.audio.done` | `azure_event` | Todo el audio del turno fue enviado |
| `response.animation_viseme.delta` | `viseme_chunk` | `viseme_id` + `audio_offset` del evento Azure |
| `response.animation_viseme.done` | `azure_event` | Todos los visemas del turno fueron enviados |
| `response.animation_blendshapes.delta` | `blendshapes_chunk` | Lee campo `delta` o `blendshapes` del evento |
| `response.animation_blendshapes.done` | `azure_event` | Todos los blendshapes del turno fueron enviados |
| `response.output_text.delta` | `transcript_delta` | Texto parcial de la respuesta (campo `delta`) |
| `response.text.delta` | `transcript_delta` | Alternativa para texto parcial |
| `response.done` | `response_done` | Fin de turno. Incluye `readyForNextTurn: true` |
| `error` | `error` | Extrae `error.message` del evento Azure |
| `input_audio_buffer.speech_started` | `azure_event` | El VAD detectó inicio de habla |
| `input_audio_buffer.speech_stopped` | `azure_event` | El VAD detectó fin de habla |
| `input_audio_buffer.committed` | `azure_event` | El buffer fue commiteado |
| Cualquier otro evento | `azure_event` | Reenviado con `raw` JSON completo para depuración |

---

## 10. Flujo Completo de una Sesión

```
 Frontend (Browser)              Backend (.NET 8)                Azure Voice Live
	  │                               │                                │
	  │  GET /api/AzureAgents/        │                                │
	  │  voice-live                   │                                │
	  │  (Upgrade: websocket) ──────► │                                │
	  │                               │                                │
	  │                               │  DefaultAzureCredential        │
	  │                               │  → obtiene Bearer token        │
	  │                               │                                │
	  │                               │  ConnectAsync(wss://...)  ───► │
	  │                               │  Header: Authorization: Bearer │
	  │                               │                                │
	  │                               │  SendAsync(session.update) ──► │
	  │                               │  (voz, VAD, animación, audio)  │
	  │                               │                                │
	  │                               │ ◄── session.created ────────── │
	  │ ◄── session_started ───────── │                                │
	  │ ◄── session_updated ───────── │                                │
	  │                               │ ◄── session.updated ────────── │
	  │ ◄── session_updated ───────── │                                │
	  │                               │                                │
	  │  ════════════════════════ TURNO 1 ═══════════════════════════  │
	  │                               │                                │
	  │  input_audio_chunk ─────────► │  input_audio_buffer.append ──► │
	  │  (PCM16 base64, ~20ms/chunk)  │  (reenvío del audio)           │
	  │  input_audio_chunk ─────────► │  input_audio_buffer.append ──► │
	  │  input_audio_chunk ─────────► │  input_audio_buffer.append ──► │
	  │  ... (N chunks mientras       │  ...                           │
	  │       el usuario habla)       │                                │
	  │                               │ ◄── speech_started ─────────── │
	  │ ◄── azure_event ────────────  │  (VAD detectó voz)             │
	  │                               │                                │
	  │  commit_audio ──────────────► │  input_audio_buffer.commit ──► │
	  │  request_response ──────────► │  response.create ────────────► │
	  │                               │                                │
	  │                               │ ◄── input_audio_buffer.        │
	  │                               │     committed ──────────────── │
	  │ ◄── azure_event ────────────  │                                │
	  │                               │                                │
	  │                               │ ◄── response.audio.delta ───── │  ┐
	  │ ◄── audio_chunk ────────────  │  (audio PCM16 streaming)       │  │
	  │                               │ ◄── response.audio.delta ───── │  │
	  │ ◄── audio_chunk ────────────  │                                │  │ Streaming
	  │                               │ ◄── response.animation_        │  │ simultáneo
	  │                               │     viseme.delta ───────────── │  │
	  │ ◄── viseme_chunk ───────────  │  { visemeId: 14 }              │  │
	  │                               │ ◄── response.output_text.      │  │
	  │                               │     delta ──────────────────── │  │
	  │ ◄── transcript_delta ───────  │  { text: "Hola, " }            │  ┘
	  │                               │  ... (más audio, visemas,      │
	  │                               │       texto en paralelo)       │
	  │                               │                                │
	  │                               │ ◄── response.audio.done ─────  │
	  │ ◄── azure_event ────────────  │                                │
	  │                               │ ◄── response.done ──────────── │
	  │ ◄── response_done ──────────  │  { readyForNextTurn: true }    │
	  │                               │                                │
	  │  ════════════════════════ TURNO 2 ═══════════════════════════  │
	  │                               │                                │
	  │  input_audio_chunk ─────────► │  input_audio_buffer.append ──► │
	  │  ... (repite el ciclo)        │                                │
	  │                               │                                │
	  │  ════════════════════════ FIN SESIÓN ════════════════════════  │
	  │                               │                                │
	  │  [usuario cierra la página]   │                                │
	  │  close ─────────────────────► │  CloseAsync() ───────────────► │
	  │ ◄── close ───────────────────  │ ◄── close ──────────────────  │
	  │                               │  (timeout 5 seg)               │
	  │                               │                                │
```

---

## 11. Turn Detection: `azure_semantic_vad`

El backend configura **VAD semántico del servidor** en el `session.update`:

```json
"turn_detection": {
  "type": "azure_semantic_vad",
  "threshold": 0.5,
  "prefix_padding_ms": 300,
  "silence_duration_ms": 800
}
```

| Parámetro | Valor | Descripción |
|-----------|-------|-------------|
| `type` | `azure_semantic_vad` | Detección de turno semántica del servidor (Azure gestiona cuándo el usuario terminó de hablar, no solo por silencio sino por contexto semántico). |
| `threshold` | `0.5` | Sensibilidad de detección de voz (0.0–1.0). |
| `prefix_padding_ms` | `300` | Audio previo al inicio detectado que se incluye en el buffer (ms). |
| `silence_duration_ms` | `800` | Duración de silencio para considerar fin de turno (ms). |

### Comportamiento automático del VAD

Con `azure_semantic_vad`, Azure gestiona los turnos automáticamente:
1. Detecta inicio de habla → envía `input_audio_buffer.speech_started`
2. Detecta fin de habla/turno → envía `speech_stopped` → auto-commit → auto-respuesta

### Modelo híbrido (VAD automático + commit manual)

El frontend también puede enviar `commit_audio` + `request_response` como **fallback explícito**:
- Si el usuario **suelta un botón** de grabación, el stream de audio se interrumpe y el VAD no puede detectar silencio.
- `commit_audio` → `input_audio_buffer.commit` en Azure → fuerza el procesamiento del buffer acumulado.
- `request_response` → `response.create` en Azure → solicita explícitamente la generación de respuesta.

> ⚠️ **Importante:** No se usa `input_audio_buffer.clear` entre turnos. El `clear` interfiere con el estado interno del VAD y puede romper el procesamiento de los turnos siguientes.

---

## 12. Animación Facial: Visemas y Blendshapes

### Visemas

Se configuran con `"outputs": ["viseme_id"]` en `session.update`.

Azure envía eventos `response.animation_viseme.delta` con un **ID de visema (0–21)** que representa una posición simplificada de boca y labios:

```json
{ "type": "viseme_chunk", "data": { "visemeId": 6, "audioOffset": 0.250 } }
```

| Viseme ID | Posición |
|-----------|----------|
| 0 | Silencio / boca cerrada |
| 1 | æ, ə, ʌ |
| 2 | ɑ |
| 3 | ɔ |
| 4 | e, ɪ |
| 5 | ɛ |
| 6 | ɝ |
| 7 | j, i, ɪ |
| 8 | w, u |
| 9 | o |
| 10 | aʊ |
| 11 | ɔɪ |
| 12 | aɪ |
| 13 | h |
| 14 | r, ɝ |
| 15 | l |
| 16 | s, z |
| 17 | ʃ, tʃ, dʒ, ʒ |
| 18 | ð |
| 19 | f, v |
| 20 | d, t, n, θ |
| 21 | k, g, ŋ |

> **Requisito:** Para recibir visemas, la voz debe ser de tipo `azure-standard` (ej: `es-ES-AbrilNeural`, `es-ES-AlvaroNeural`). Las voces OpenAI como `alloy` **no generan visemas**.

### Blendshapes (animación 3D avanzada)

Para recibir blendshapes ARKit en lugar de (o además de) visemas, cambiar en `session.update`:

```json
"animation": {
  "model_name": "default",
  "outputs": ["blendshapes"]
}
```

Azure enviará `response.animation_blendshapes.delta` con **52 valores float** (0.0–1.0) que mapean a los blendshapes estándar de ARKit, permitiendo una animación facial mucho más detallada.

El backend mapea estos eventos a `blendshapes_chunk`:
```json
{ "type": "blendshapes_chunk", "data": { "blendshapes": [0.0, 0.12, 0.03, ...] } }
```

---

## 13. Multi-turno

La sesión WebSocket soporta **múltiples turnos de conversación sin reconectar**. El contexto del agente se mantiene en Azure entre turnos (el historial de conversación es gestionado por el agente en Azure AI Foundry).

### Señal de fin de turno

Al recibir `response_done`, el frontend sabe que puede iniciar el siguiente turno:

```json
{
  "type": "response_done",
  "data": {
	"eventType": "response.done",
	"readyForNextTurn": true
  }
}
```

### Consideraciones para el frontend

1. **`AudioContext` y `MediaStream`** deben **reutilizarse** entre turnos. Crear uno nuevo por turno genera latencia y puede fallar por políticas del navegador.
2. Al parar de grabar, desconectar el nodo de procesamiento (`ScriptProcessorNode` / `AudioWorkletNode`) pero **NO** cerrar el `AudioContext`.
3. Para el siguiente turno, crear nuevos nodos de procesamiento sobre el mismo `AudioContext`.
4. Liberar `AudioContext` y `MediaStream` únicamente al finalizar la sesión completa (al hacer `ws.close()`).

### Ciclo típico multi-turno

```
Turno 1: [grabar] → input_audio_chunk × N → commit_audio → request_response → [esperar response_done]
Turno 2: [grabar] → input_audio_chunk × N → commit_audio → request_response → [esperar response_done]
Turno N: ...
Fin:      ws.close() → liberar AudioContext, MediaStream
```

---

## 14. Manejo de Errores y Resiliencia

### Códigos de error enviados al frontend

| `code` | Causa |
|--------|-------|
| `parse_error` | El mensaje del frontend no es JSON válido o le falta el campo `type`. |
| `websocket_error` | Error de conexión WebSocket durante la sesión. |
| `internal_error` | Excepción inesperada en el backend. |
| `azure_error` | Azure envió un evento `error` con un mensaje de error. |
| `azure_disconnected` | Se perdió la conexión con Azure (excepción en `ReceiveAsync`). |
| `azure_closed` | Azure cerró la conexión (frame `Close` recibido). |

**Formato del mensaje de error:**
```json
{
  "type": "error",
  "data": {
	"message": "Lost connection to voice service",
	"code": "azure_disconnected"
  }
}
```

### Mecanismos de resiliencia

| Mecanismo | Descripción |
|-----------|-------------|
| **Error por mensaje** | Los errores al procesar un mensaje individual del cliente se capturan y loguean, pero la sesión **continúa**. Solo se cierra si el socket está roto. |
| **`SemaphoreSlim` para escrituras** | Las escrituras al WebSocket del cliente están serializadas con un semáforo (las tareas `AzureToClient` y el reporting de errores pueden coincidir en el tiempo). |
| **Drop silencioso** | Si el WebSocket de Azure no está en estado `Open`, el mensaje se descarta con un log de error en lugar de lanzar excepción. |
| **Timeout de cierre** | El cierre limpio de ambos sockets tiene un timeout de **5 segundos** para evitar bloqueos al finalizar la sesión. |
| **`SafeAwait`** | Las tareas concurrentes se esperan absorbiendo `OperationCanceledException` para no enmascarar errores reales. |
| **`CancellationTokenSource` enlazado** | El `CancellationToken` de la solicitud HTTP (`HttpContext.RequestAborted`) está enlazado al `CancellationTokenSource` interno; si el cliente desconecta el HTTP, se cancela toda la sesión. |

---

## 15. Observabilidad y Logs

### Contadores de sesión

Al finalizar cada sesión, el handler registra:

```
[VoiceLiveWebSocketHandler] Session ended.
Audio chunks sent to Azure: 64,
Audio chunks received from Azure: 24,
Blendshapes events received: 0
```

| Contador | Descripción |
|----------|-------------|
| `_audioChunksSentToAzure` | Fragmentos `input_audio_buffer.append` enviados (= `input_audio_chunk` recibidos del cliente). |
| `_audioChunksReceivedFromAzure` | Fragmentos `response.audio.delta` recibidos de Azure. |
| `_blendshapesReceived` | Eventos `response.animation_blendshapes.delta` recibidos. |

### Mensajes de log destacados

| Nivel | Mensaje | Contexto |
|-------|---------|---------|
| `Information` | `[VoiceLiveWebSocketHandler] Client connected` | Inicio de sesión |
| `Information` | `[AzureVoiceLiveClient] Connecting to Azure: wss://...` | Antes de conectar |
| `Information` | `[AzureVoiceLiveClient] session.update sent` | Configuración enviada |
| `Information` | `[VoiceLiveWebSocketHandler] Turn completed (response.done)` | Fin de turno |
| `Information` | `[VoiceLiveWebSocketHandler] Session ended. Audio chunks...` | Fin de sesión con métricas |
| `Error` | `[AzureVoiceLiveClient] Failed to connect to Azure. URL: ...` | Fallo de conexión con diagnóstico |
| `Error` | `[AzureVoiceLiveClient] Message dropped — Azure WebSocket state is X` | Mensaje descartado por estado incorrecto |
| `Error` | `[VoiceLiveWebSocketHandler] Azure error event: <mensaje>` | Error recibido de Azure |

---

## 16. Ejemplo de Integración Frontend

Esquema mínimo en TypeScript/JavaScript:

```typescript
const ws = new WebSocket('wss://your-api.com/api/AzureAgents/voice-live');
let audioContext: AudioContext;
let mediaStream: MediaStream;

ws.onopen = async () => {
  // Inicializar AudioContext y micrófono UNA SOLA VEZ por sesión
  audioContext = new AudioContext({ sampleRate: 24000 });
  mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  console.log('WebSocket conectado, esperando session_started...');
};

ws.onmessage = (event) => {
  const msg = JSON.parse(event.data);

  switch (msg.type) {
	case 'session_started':
	  console.log('Sesión activa. Listo para grabar.');
	  startRecording();
	  break;

	case 'audio_chunk':
	  // Decodificar base64 PCM16 y reproducir
	  const pcm = base64ToPcm16(msg.data.audioBase64);
	  playAudioChunk(audioContext, pcm);
	  break;

	case 'viseme_chunk':
	  // Animar avatar con el visema recibido
	  animateAvatar(msg.data.visemeId, msg.data.audioOffset);
	  break;

	case 'transcript_delta':
	  // Mostrar texto parcial en la UI
	  appendTranscript(msg.data.text);
	  break;

	case 'response_done':
	  console.log('Turno completado. Listo para el siguiente.');
	  // El AudioContext sigue activo — no cerrarlo
	  break;

	case 'error':
	  console.error(`Error [${msg.data.code}]: ${msg.data.message}`);
	  break;
  }
};

function startRecording() {
  const source = audioContext.createMediaStreamSource(mediaStream);
  const processor = audioContext.createScriptProcessor(4096, 1, 1);

  processor.onaudioprocess = (e) => {
	const float32 = e.inputBuffer.getChannelData(0);
	const pcm16Base64 = float32ToPcm16Base64(float32);
	ws.send(JSON.stringify({
	  type: 'input_audio_chunk',
	  data: { audioBase64: pcm16Base64 }
	}));
  };

  source.connect(processor);
  processor.connect(audioContext.destination);
}

function stopRecording() {
  // Solo desconectar los nodos — NO cerrar el AudioContext
  ws.send(JSON.stringify({ type: 'commit_audio' }));
  ws.send(JSON.stringify({ type: 'request_response' }));
}

function endSession() {
  ws.close();
  audioContext.close();   // Solo aquí se libera el AudioContext
  mediaStream.getTracks().forEach(t => t.stop());
}
```

---

*Documento generado a partir del código fuente de la rama `DEV-7501_conexion-avatar-con-azure`.*

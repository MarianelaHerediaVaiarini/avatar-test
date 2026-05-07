# Documentación Completa — Avatar Test (Preventor)

## 1. Descripción General

Este proyecto es una aplicación web interactiva que renderiza un **avatar 3D humanizado** con capacidad de **conversación por voz en tiempo real** mediante WebSockets. El avatar sincroniza movimientos labiales (lip-sync), parpadeo y animaciones corporales mientras el usuario habla por micrófono y recibe respuestas de audio generadas por un agente de IA (Azure OpenAI Realtime API) a través de un backend intermedio.

### Stack Tecnológico

| Tecnología | Versión | Propósito |
|---|---|---|
| React | 19.2 | Framework UI |
| Three.js | 0.182 | Motor de renderizado 3D |
| React Three Fiber | 9.5 | Binding React ↔ Three.js |
| React Three Drei | 10.7 | Helpers y abstracciones 3D |
| Leva | 0.10 | Panel de controles de debug |
| Vite | 7.3 | Bundler y dev server |
| TypeScript | 5.9 | Tipado (parcial, hooks) |
| Rhubarb Lip Sync | 1.14 | Generación de datos de lip-sync offline |

---

## 2. Estructura del Proyecto

```
avatar-test/
├── index.html                          # Entry point HTML
├── package.json                        # Dependencias y scripts
├── vite.config.js                      # Configuración de Vite
├── tsconfig.json                       # Configuración TypeScript
├── eslint.config.js                    # Configuración ESLint
│
├── public/
│   ├── animations/                     # Archivos FBX de animaciones corporales
│   │   ├── Idle.fbx
│   │   ├── Standing Greeting.fbx
│   │   └── Standing Idle.fbx
│   ├── audios/                         # Archivos de audio + JSON de lip-sync
│   │   ├── audio_1.json … audio_4.json # Datos Rhubarb lip-sync (mouthCues)
│   │   └── audio_1.mp3 … audio_4.mp3  # Archivos de audio pregrabados
│   ├── models/
│   │   └── 69941ed6d4b48fd6efb1f2bc.glb # Modelo 3D del avatar (Ready Player Me)
│   └── textures/
│       └── preventor.png               # Imagen de fondo de la app
│
├── Rhubarb-Lip-Sync-1.14.0-Windows/   # Herramienta CLI para generar lip-sync
│
└── src/
    ├── main.jsx                        # Bootstrap React
    ├── App.jsx                         # Componente raíz
    ├── App.css / index.css             # Estilos globales
    ├── components/
    │   ├── Experience.jsx              # Escena 3D (cámara, luces, avatar)
    │   ├── Avatar.jsx                  # Componente del avatar 3D
    │   └── VoiceLivePanel.tsx          # Panel de control de voz en tiempo real
    └── hooks/
        └── useVoiceLive.ts             # Hook de WebSocket + audio en tiempo real
```

---

## 3. Componentes Principales

### 3.1 `App.jsx` — Componente Raíz

Monta dos elementos principales:
1. **`<Canvas>`** de React Three Fiber con la escena 3D del avatar.
2. **`<VoiceLivePanel />`** superpuesto como UI flotante para la conversación por voz.

El fondo de la aplicación es una imagen estática (`/textures/preventor.png`) que ocupa toda la ventana. La cámara se posiciona a `[0, 1.1, 3.2]` con FOV de 45° apuntando al torso/cara del avatar.

### 3.2 `Experience.jsx` — Escena 3D

Configura:
- **`OrbitControls`**: permite al usuario rotar la cámara alrededor del avatar (target en `[0, 1, 0]`).
- **`Avatar`**: posicionado en `[0, -1.5, 0]` con escala `2`.
- **`Environment`**: iluminación HDR con preset `"sunset"`.

### 3.3 `Avatar.jsx` — Avatar 3D con Lip-Sync

Este es el componente central del avatar. Maneja:

#### 3.3.1 Carga del Modelo
- Modelo GLB de **Ready Player Me** (`/models/69941ed6d4b48fd6efb1f2bc.glb`).
- Se clona con `SkeletonUtils.clone()` para evitar conflictos si se instancian múltiples avatares.
- Nodos renderizados: `Wolf3D_Hair`, `Wolf3D_Body`, `Wolf3D_Outfit_Bottom`, `Wolf3D_Outfit_Footwear`, `Wolf3D_Outfit_Top`, `EyeLeft`, `EyeRight`, `Wolf3D_Head`, `Wolf3D_Teeth`.

#### 3.3.2 Animaciones Corporales
Se cargan **3 animaciones FBX**:
| Animación | Archivo | Uso |
|---|---|---|
| `Idle` | `/animations/Idle.fbx` | Respiración y micro-movimientos |
| `StandingIdle` | `/animations/Standing Idle.fbx` | Postura más relajada |
| `StandingGreeting` | `/animations/Standing Greeting.fbx` | Saludo (cargada pero no usada activamente) |

Las animaciones `Idle` y `StandingIdle` corren **simultáneamente** y se mezclan suavemente. Cada 8–15 segundos se alterna el peso entre ambas para darle variedad al movimiento del avatar.

#### 3.3.3 Sistema de Parpadeo
- Parpadeo automático cada **2–6 segundos** (aleatorio).
- Duración de cierre: **60ms**, apertura: **100ms**.
- Probabilidad del **20%** de doble parpadeo.
- Aplica morph target `eyesClosed` en `Wolf3D_Head`, `EyeLeft` y `EyeRight`.

#### 3.3.4 Sistema de Lip-Sync (Offline)
Utiliza datos pregenerados por **Rhubarb Lip Sync** (archivos JSON en `/audios/`).

**Mapeo Rhubarb → Visemes:**

Los datos de Rhubarb contienen `mouthCues` con valores de boca (`A`–`I`, `X`). Cada letra se mapea a una combinación de morph targets:

| Rhubarb | Morph Targets |
|---|---|
| `X` (silencio) | `viseme_sil: 1.0` |
| `A` | `viseme_aa: 1.0` |
| `B` | `viseme_PP: 0.8, viseme_aa: 0.2` |
| `C` | `viseme_I: 0.6, viseme_E: 0.4` |
| `D` | `viseme_O: 0.7, viseme_U: 0.3` |
| `E` | `viseme_U: 1.0` |
| `F` | `viseme_FF: 1.0` |
| `G` | `viseme_nn: 0.7, viseme_DD: 0.3` |
| `H` | `viseme_TH: 1.0` |
| `I` | `viseme_I: 0.7, viseme_E: 0.3` |

**Suavizado exponencial**: Los morph targets no saltan directamente al valor objetivo. Se usa interpolación exponencial con factor `k`:
- **Attack** (abrir boca): `k = 18` (rápido)
- **Release** (cerrar boca): `k = 12` (más suave)

**Fórmula**: `current + (target - current) × (1 - e^(-k × dt))`

#### 3.3.5 Panel de Debug (Leva)
Expone controles:
- **`playAudio`**: toggle para reproducir/pausar el audio pregrabado.
- **`script`**: selector del audio (`audio_1` a `audio_4`).

---

## 4. Conversación por Voz en Tiempo Real (WebSocket)

### 4.1 Arquitectura General

```
┌──────────────┐     WebSocket (JSON)     ┌─────────────────┐     Azure OpenAI
│   Browser     │ ◄──────────────────────► │   Backend API    │ ◄──► Realtime API
│  (React App)  │                          │  (.NET / otro)   │
│               │                          │                  │
│  Micrófono ──►│── input_audio_chunk ───► │                  │
│               │                          │                  │
│  ◄── Speaker  │◄── audio_chunk ──────── │                  │
│               │◄── transcript_delta ──── │                  │
│               │◄── blendshapes_chunk ─── │                  │
│               │◄── viseme_chunk ──────── │                  │
└──────────────┘                          └─────────────────┘
```

### 4.2 Endpoint WebSocket

**URL**: `wss://{apiBaseUrl}/api/AzureAgents/voice-live`

- **Base URL por defecto**: `wss://localhost:44341`
- Configurable via prop `apiBaseUrl` en `<VoiceLivePanel>`.
- Si se pasa una URL con esquema `http/https`, se convierte automáticamente a `ws/wss`.

### 4.3 Protocolo de Mensajes

Todos los mensajes se envían como **JSON** con la estructura:

```typescript
interface Envelope {
  type: string;
  data?: Record<string, unknown>;
}
```

#### 4.3.1 Mensajes del Cliente → Servidor

| Tipo | Datos | Descripción |
|---|---|---|
| `input_audio_chunk` | `{ audioBase64: string }` | Chunk de audio PCM16 a 24kHz, codificado en Base64 |
| `commit_audio` | — | Indica que el usuario terminó de hablar; el audio está completo |
| `request_response` | — | Solicita al agente que procese el audio y genere respuesta |
| `cancel_response` | — | Cancela la respuesta en curso |
| `ping` | — | Keep-alive (cada 25 segundos) |

#### 4.3.2 Mensajes del Servidor → Cliente

| Tipo | Datos | Descripción |
|---|---|---|
| `session_started` | — | Confirma que la sesión WebSocket está lista |
| `audio_chunk` | `{ audioBase64: string }` | Chunk de audio de respuesta (PCM16, 24kHz, Base64) |
| `transcript_delta` | `{ text: string }` | Fragmento incremental de la transcripción de la respuesta |
| `blendshapes_chunk` | objeto | Datos de blendshapes para animar el avatar (facial) |
| `viseme_chunk` | objeto | Datos de visemas para lip-sync en tiempo real |
| `response_done` | — | Indica que la respuesta del agente terminó |
| `error` | `{ message: string }` | Error del servidor |
| `pong` | — | Respuesta al ping |
| `session_updated` | objeto | Información de actualización de sesión |
| `azure_event` | `{ eventType, raw }` | Eventos nativos de Azure OpenAI reenviados |

### 4.4 Hook `useVoiceLive` — Detalle Completo

Ubicación: `src/hooks/useVoiceLive.ts`

#### 4.4.1 Estado Expuesto

```typescript
type ConnectionStatus = "idle" | "connecting" | "connected" | "error";

interface UseVoiceLiveReturn {
  status: ConnectionStatus;  // Estado de la conexión WebSocket
  isRecording: boolean;       // ¿Está capturando audio del micrófono?
  isPlaying: boolean;         // ¿Está reproduciendo audio de respuesta?
  transcript: string;         // Transcripción acumulada de la respuesta
  error: string | null;       // Último error (si hay)
  connect: () => void;        // Establecer conexión WebSocket
  disconnect: () => void;     // Cerrar conexión y liberar recursos
  toggleRecording: () => void; // Iniciar/detener grabación de micrófono
  cancelResponse: () => void;  // Cancelar respuesta en curso
}
```

#### 4.4.2 Captura de Audio (Micrófono)

1. Se solicita acceso al micrófono via `navigator.mediaDevices.getUserMedia()`.
2. Se crea un `AudioContext` a **24,000 Hz** (sample rate requerido por Azure OpenAI Realtime).
3. Se usa `ScriptProcessorNode` con buffer de **4096 muestras**.
4. Cada chunk de audio:
   - Se verifica que tenga señal (amplitud > 0.001) para evitar enviar silencio.
   - Se convierte de `Float32Array` → `Int16Array` (PCM16).
   - Se codifica en **Base64**.
   - Se envía al servidor como `input_audio_chunk`.

**Configuración del micrófono:**
- `sampleRate: 24000`
- `channelCount: 1` (mono)
- `echoCancellation: true`
- `noiseSuppression: true`

#### 4.4.3 Reproducción de Audio (Respuesta)

1. Los chunks `audio_chunk` se reciben como PCM16 Base64.
2. Se decodifican a `Float32Array`.
3. Se encolan en un buffer de reproducción (`playbackQueue`).
4. Se reproducen secuencialmente via `AudioContext.createBufferSource()`.
5. Se programa cada chunk para que suene inmediatamente después del anterior (`playbackNextTimeRef`).
6. Al terminar el último chunk, se marca `isPlaying = false`.

#### 4.4.4 Flujo de Conversación

```
1. Usuario presiona "Iniciar escucha"
   └─► startRecording()
       └─► Se abre micrófono, se envían chunks continuamente

2. Usuario presiona "Escuchando…" (stop)
   └─► stopRecording()
       ├─► Valida duración mínima (≥ 300ms) y chunks enviados
       ├─► Si hay respuesta previa en curso:
       │   ├─► Envía cancel_response
       │   ├─► Limpia cola de reproducción
       │   └─► Marca commit como pendiente (pendingCommit)
       └─► Si no hay respuesta en curso:
           ├─► Envía commit_audio
           └─► Envía request_response

3. Servidor procesa y responde:
   ├─► audio_chunk → se encola y reproduce
   ├─► transcript_delta → se acumula en transcript
   ├─► blendshapes_chunk / viseme_chunk → se almacenan para animación
   └─► response_done → marca fin, procesa commits pendientes

4. Si hay commit pendiente tras response_done:
   └─► Se envían automáticamente commit_audio + request_response
```

#### 4.4.5 Manejo de Interrupciones

El sistema soporta **barge-in** (interrumpir al avatar mientras habla):
- Si el usuario habla mientras el avatar responde, se envía `cancel_response`.
- La cola de audio se vacía inmediatamente.
- El nuevo audio del usuario se encola como `pendingCommit`.
- Cuando llega `response_done` (o timeout de 3 segundos), se envía el commit pendiente.

#### 4.4.6 Keep-Alive

Se envía un mensaje `ping` cada **25 segundos** para mantener la conexión WebSocket abierta. El servidor responde con `pong`.

#### 4.4.7 Manejo de Eventos Azure

El servidor reenvía ciertos eventos nativos de Azure OpenAI como `azure_event`:
- **`response.audio_transcript.delta`**: se extrae el campo `delta` del JSON raw y se acumula en el transcript.
- **`response.done`**: funciona como respaldo de `response_done` nativo.

### 4.5 Conversión de Audio

#### Float32 → PCM16 Base64 (envío)
```
Float32Array (rango -1.0 a 1.0)
  → Clamp a [-1, 1]
  → Multiplicar por 0x8000 (negativo) o 0x7FFF (positivo)
  → Int16Array
  → Uint8Array (vista de bytes)
  → String binario (fromCharCode)
  → Base64 (btoa)
```

#### PCM16 Base64 → Float32 (recepción)
```
Base64
  → String binario (atob)
  → Uint8Array
  → Int16Array
  → Dividir por 0x8000 (negativo) o 0x7FFF (positivo)
  → Float32Array (rango -1.0 a 1.0)
```

---

## 5. Panel de Control de Voz (`VoiceLivePanel.tsx`)

Componente UI flotante posicionado en la esquina inferior derecha (`position: fixed`).

### 5.1 Estados Visuales

| Estado | Color | Label | Acciones disponibles |
|---|---|---|---|
| `idle` | Gris (#888) | Desconectado | Botón "Conectar" |
| `connecting` | Amarillo (#f0ad4e) | Conectando… | Botón "Desconectar" |
| `connected` | Verde (#5cb85c) | Conectado | Botón "Desconectar" + controles de voz |
| `error` | Rojo (#d9534f) | Error | Botón "Conectar" + mensaje de error |

### 5.2 Controles

- **Botón circular grande (180×180px)**: Toggle de grabación.
  - Estado inactivo: "🎤 Iniciar escucha" (fondo semi-transparente).
  - Estado activo: "🎙️ Escuchando…" (fondo verde, escala 1.06x).
- **Indicador de reproducción**: "▶ Reproduciendo…" visible cuando el avatar habla.
- **Botón "Cancelar"**: Interrumpe la respuesta en curso.
- **Área de transcripción**: Muestra la respuesta textual con scroll.

---

## 6. Recursos Estáticos

### 6.1 Modelo 3D
- Formato: **GLB** (GL Transmission Format Binary)
- Origen: **Ready Player Me** (basado en el ID del archivo)
- Morph targets incluidos: visemas estándar (`viseme_aa`, `viseme_PP`, `viseme_FF`, etc.) + `eyesClosed`

### 6.2 Animaciones
- Formato: **FBX**
- Origen: **Mixamo** (inferido por el naming convention)

### 6.3 Lip-Sync Offline
- Herramienta: **Rhubarb Lip Sync 1.14.0** (incluida en el repo)
- Genera archivos JSON con `mouthCues` (timestamp + letra de boca A–I, X)
- Se usan para sincronizar labios con audios pregrabados (modo debug)

---

## 7. Scripts de Desarrollo

```bash
npm run dev      # Inicia el servidor de desarrollo Vite
npm run build    # Genera el build de producción
npm run preview  # Previsualiza el build de producción
npm run lint     # Ejecuta ESLint
```

---

## 8. Diagrama de Flujo — Sesión Completa

```
┌─────────┐          ┌──────────┐          ┌───────────────┐
│ Usuario  │          │  Browser │          │   Backend WS  │
└────┬─────┘          └────┬─────┘          └──────┬────────┘
     │  Click "Conectar"   │                       │
     │────────────────────►│  new WebSocket(url)   │
     │                     │──────────────────────►│
     │                     │   session_started     │
     │                     │◄──────────────────────│
     │                     │                       │
     │  Click "Iniciar"    │                       │
     │────────────────────►│  getUserMedia()       │
     │                     │  input_audio_chunk ×N │
     │                     │──────────────────────►│
     │                     │  input_audio_chunk ×N │
     │                     │──────────────────────►│
     │  Click "Detener"    │                       │
     │────────────────────►│  commit_audio         │
     │                     │──────────────────────►│
     │                     │  request_response     │
     │                     │──────────────────────►│
     │                     │                       │
     │                     │  audio_chunk ×N       │
     │                     │◄──────────────────────│
     │  🔊 Escucha audio   │  transcript_delta ×N  │
     │◄────────────────────│◄──────────────────────│
     │                     │  response_done        │
     │                     │◄──────────────────────│
     │                     │                       │
     │  Click "Desconectar"│                       │
     │────────────────────►│  ws.close()           │
     │                     │──────────────────────►│
     └────────────────────────────────────────────────
```

---

## 9. Consideraciones Técnicas

### 9.1 Sample Rate
Todo el pipeline de audio (captura y reproducción) opera a **24,000 Hz**, que es el sample rate requerido por la Azure OpenAI Realtime API.

### 9.2 Formato de Audio
**PCM16 codificado en Base64** en ambas direcciones. No se usa compresión (Opus, MP3, etc.) para minimizar latencia.

### 9.3 Detección de Silencio
El cliente filtra chunks de audio sin señal significativa (amplitud < 0.001) para reducir tráfico de red innecesario.

### 9.4 Duración Mínima
Si la grabación dura menos de **300ms** o no se enviaron chunks, el commit se descarta para evitar enviar ruido accidental.

### 9.5 Timeout de Cancelación
Si tras enviar `cancel_response` no llega `response_done` en **3 segundos**, el sistema fuerza el envío del commit pendiente.

### 9.6 ScriptProcessorNode (Deprecación)
El código usa `ScriptProcessorNode` que está deprecado en favor de `AudioWorklet`. Funciona en todos los navegadores actuales pero podría requerir migración futura.

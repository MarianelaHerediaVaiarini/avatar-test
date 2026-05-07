import { useCallback, useEffect, useRef, useState } from "react";
import { visemeStore } from "../stores/visemeStore";

// ── Types ──────────────────────────────────────────────────────────────

export type ConnectionStatus = "idle" | "connecting" | "connected" | "error";

interface Envelope {
  type: string;
  data?: Record<string, unknown>;
}

interface UseVoiceLiveOptions {
  apiBaseUrl?: string;
}

interface UseVoiceLiveReturn {
  status: ConnectionStatus;
  isRecording: boolean;
  isPlaying: boolean;
  transcript: string;
  error: string | null;
  connect: () => void;
  disconnect: () => void;
  toggleRecording: () => void;
  cancelResponse: () => void;
}

// ── Helpers ────────────────────────────────────────────────────────────

const SAMPLE_RATE = 24_000;

function float32ToPcm16Base64(float32: Float32Array): string {
  const int16 = new Int16Array(float32.length);
  for (let i = 0; i < float32.length; i++) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  const bytes = new Uint8Array(int16.buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function pcm16Base64ToFloat32(base64: string): Float32Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const int16 = new Int16Array(bytes.buffer);
  const float32 = new Float32Array(int16.length);
  for (let i = 0; i < int16.length; i++) {
    float32[i] = int16[i] / (int16[i] < 0 ? 0x8000 : 0x7fff);
  }
  return float32;
}

function buildWsUrl(apiBaseUrl: string): string {
  let base = apiBaseUrl.replace(/\/+$/, "");
  base = base.replace(/^http/, "ws");
  return `${base}/api/AzureAgents/voice-live`;
}

// ── Hook ───────────────────────────────────────────────────────────────

export function useVoiceLive(
  options: UseVoiceLiveOptions = {}
): UseVoiceLiveReturn {
  const { apiBaseUrl = "wss://localhost:44341" } = options;

  const [status, setStatus] = useState<ConnectionStatus>("idle");
  const [isRecording, setIsRecording] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [transcript, setTranscript] = useState("");
  const [error, setError] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const micContextRef = useRef<AudioContext | null>(null);
  const micProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const micSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);

  const playbackContextRef = useRef<AudioContext | null>(null);
  const playbackQueueRef = useRef<Float32Array[]>([]);
  const isPlayingRef = useRef(false);
  const playbackNextTimeRef = useRef(0);

  const blendshapesRef = useRef<unknown[]>([]);
  const visemeRef = useRef<unknown[]>([]);

  const pingIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const audioChunksSentRef = useRef(0);
  const recordingStartedAtRef = useRef(0);
  const isRecordingRef = useRef(false);
  const recordingSessionIdRef = useRef(0);
  const responseInProgressRef = useRef(false);
  const pendingCommitRef = useRef(false);
  const cancelTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── Send helper ──────────────────────────────────────────────────────

  const send = useCallback((envelope: Envelope) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      console.warn("[VoiceLive] → SEND FAILED (socket not open)", envelope.type);
      return;
    }
    if (envelope.type !== "input_audio_chunk") {
      console.log("[VoiceLive] →", envelope.type);
    }
    ws.send(JSON.stringify(envelope));
  }, []);

  // ── Audio playback ───────────────────────────────────────────────────

  const schedulePlayback = useCallback(() => {
    const ctx = playbackContextRef.current;
    if (!ctx) return;

    while (playbackQueueRef.current.length > 0) {
      const samples = playbackQueueRef.current.shift()!;
      const buffer = ctx.createBuffer(1, samples.length, SAMPLE_RATE);
      buffer.getChannelData(0).set(samples);

      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);

      const now = ctx.currentTime;
      const startAt = Math.max(now, playbackNextTimeRef.current);
      source.start(startAt);
      playbackNextTimeRef.current = startAt + buffer.duration;

      source.onended = () => {
        // If it was the last scheduled chunk, mark playback as done
        if (
          playbackQueueRef.current.length === 0 &&
          ctx.currentTime >= playbackNextTimeRef.current - 0.05
        ) {
          isPlayingRef.current = false;
          setIsPlaying(false);
          visemeStore.reset();
        }
      };
    }
  }, []);

  const enqueueAudio = useCallback(
    (base64: string) => {
      const samples = pcm16Base64ToFloat32(base64);
      playbackQueueRef.current.push(samples);

      if (!isPlayingRef.current) {
        isPlayingRef.current = true;
        setIsPlaying(true);
        visemeStore.startPlayback();
        playbackNextTimeRef.current = 0;
      }
      schedulePlayback();
    },
    [schedulePlayback]
  );

  // ── WebSocket message handler ────────────────────────────────────────

  const handleMessage = useCallback(
    (event: MessageEvent) => {
      let envelope: Envelope;
      try {
        envelope = JSON.parse(event.data as string);
      } catch {
        console.warn("[VoiceLive] Non-JSON message received", event.data);
        return;
      }

      const { type, data } = envelope;
      console.log("[VoiceLive] ←", type, data ?? "");

      switch (type) {
        case "session_started":
          console.log("[VoiceLive] Session started — ready to send audio");
          break;

        case "audio_chunk":
          if (data?.audioBase64) {
            enqueueAudio(data.audioBase64 as string);
          }
          break;

        case "blendshapes_chunk":
          blendshapesRef.current.push(data);
          break;

        case "viseme_chunk":
          visemeRef.current.push(data);
          if (data?.visemeId !== undefined) {
            visemeStore.enqueue(data.visemeId as number);
          }
          break;

        case "transcript_delta":
          if (data?.text) {
            setTranscript((prev) => prev + (data.text as string));
          }
          break;

        case "response_done":
          console.log("[VoiceLive] Response done");
          responseInProgressRef.current = false;
          if (cancelTimeoutRef.current) {
            clearTimeout(cancelTimeoutRef.current);
            cancelTimeoutRef.current = null;
          }
          if (pendingCommitRef.current) {
            pendingCommitRef.current = false;
            console.log("[VoiceLive] Sending queued commit_audio + request_response");
            send({ type: "commit_audio" });
            send({ type: "request_response" });
            responseInProgressRef.current = true;
          }
          break;

        case "error":
          console.error("[VoiceLive] Error:", data);
          setError((data?.message as string) ?? "Unknown error");
          // If error mentions "no active response" or similar, reset the flag
          responseInProgressRef.current = false;
          break;

        case "pong":
          break;

        case "session_updated":
          console.log("[VoiceLive] Info event:", type, data);
          break;

        case "azure_event": {
          const eventType = data?.eventType as string | undefined;
          // Backend sends transcript deltas as azure_event — extract them
          if (eventType === "response.audio_transcript.delta") {
            try {
              const raw = JSON.parse(data?.raw as string);
              if (raw?.delta) {
                setTranscript((prev) => prev + raw.delta);
              }
            } catch { /* ignore parse errors */ }
          }
          // Handle response.done arriving as azure_event (backup for response_done)
          if (eventType === "response.done") {
            console.log("[VoiceLive] Response done (via azure_event)");
            responseInProgressRef.current = false;
            if (cancelTimeoutRef.current) {
              clearTimeout(cancelTimeoutRef.current);
              cancelTimeoutRef.current = null;
            }
            if (pendingCommitRef.current) {
              pendingCommitRef.current = false;
              console.log("[VoiceLive] Sending queued commit_audio + request_response");
              send({ type: "commit_audio" });
              send({ type: "request_response" });
              responseInProgressRef.current = true;
            }
          }
          console.log("[VoiceLive] Info event:", type, data);
          break;
        }

        default:
          console.log("[VoiceLive] Unknown message type:", type);
      }
    },
    [enqueueAudio]
  );

  // ── Connect / Disconnect ────────────────────────────────────────────

  const connect = useCallback(() => {
    if (wsRef.current) return;

    setError(null);
    setTranscript("");
    setStatus("connecting");
    blendshapesRef.current = [];
    visemeRef.current = [];

    const url = buildWsUrl(apiBaseUrl);
    console.log("[VoiceLive] Connecting to", url);
    const ws = new WebSocket(url);
    wsRef.current = ws;

    // Create playback context
    if (!playbackContextRef.current) {
      playbackContextRef.current = new AudioContext({ sampleRate: SAMPLE_RATE });
    }

    ws.onopen = () => {
      console.log("[VoiceLive] WebSocket open");
      setStatus("connected");

      // Start keep-alive ping every 25 s
      pingIntervalRef.current = setInterval(() => {
        send({ type: "ping" });
      }, 25_000);
    };

    ws.onmessage = handleMessage;

    ws.onerror = (e) => {
      console.error("[VoiceLive] WebSocket error", e);
      setStatus("error");
      setError("WebSocket connection error");
    };

    ws.onclose = (e) => {
      console.log("[VoiceLive] WebSocket closed", e.code, e.reason);
      wsRef.current = null;
      if (pingIntervalRef.current) {
        clearInterval(pingIntervalRef.current);
        pingIntervalRef.current = null;
      }
      setStatus("idle");
      setIsRecording(false);
    };
  }, [apiBaseUrl, handleMessage, send]);

  // ── Mic helpers ──────────────────────────────────────────────────────

  const disconnectMicNodes = useCallback(() => {
    if (micProcessorRef.current) {
      micProcessorRef.current.disconnect();
      micProcessorRef.current = null;
    }
    if (micSourceRef.current) {
      micSourceRef.current.disconnect();
      micSourceRef.current = null;
    }
  }, []);

  const destroyMic = useCallback(() => {
    disconnectMicNodes();
    if (micContextRef.current) {
      micContextRef.current.close();
      micContextRef.current = null;
    }
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((t) => t.stop());
      micStreamRef.current = null;
    }
  }, [disconnectMicNodes]);

  const disconnect = useCallback(() => {
    isRecordingRef.current = false;
    destroyMic();
    setIsRecording(false);

    if (playbackContextRef.current) {
      playbackContextRef.current.close();
      playbackContextRef.current = null;
    }
    playbackQueueRef.current = [];
    isPlayingRef.current = false;
    setIsPlaying(false);
    visemeStore.reset();

    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }

    if (pingIntervalRef.current) {
      clearInterval(pingIntervalRef.current);
      pingIntervalRef.current = null;
    }
    if (cancelTimeoutRef.current) {
      clearTimeout(cancelTimeoutRef.current);
      cancelTimeoutRef.current = null;
    }
    responseInProgressRef.current = false;
    pendingCommitRef.current = false;

    setStatus("idle");
  }, [destroyMic]);

  // ── Start recording (mic → WebSocket audio chunks) ───────────────────

  const startRecording = useCallback(async () => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;

    disconnectMicNodes();
    const sessionId = ++recordingSessionIdRef.current;

    setTranscript("");
    blendshapesRef.current = [];
    visemeRef.current = [];
    audioChunksSentRef.current = 0;
    isRecordingRef.current = true;

    try {
      let ctx = micContextRef.current;
      if (!ctx || ctx.state === "closed") {
        ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
        micContextRef.current = ctx;
      }
      if (ctx.state === "suspended") {
        await ctx.resume();
      }

      let stream = micStreamRef.current;
      if (!stream || stream.getTracks().every((t) => t.readyState === "ended")) {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            sampleRate: SAMPLE_RATE,
            channelCount: 1,
            echoCancellation: true,
            noiseSuppression: true,
          },
        });
        micStreamRef.current = stream;
      }

      if (recordingSessionIdRef.current !== sessionId || !isRecordingRef.current) {
        return;
      }

      const source = ctx.createMediaStreamSource(stream);
      micSourceRef.current = source;
      const processor = ctx.createScriptProcessor(4096, 1, 1);
      micProcessorRef.current = processor;

      processor.onaudioprocess = (e: AudioProcessingEvent) => {
        if (!isRecordingRef.current) return;
        const inputData = e.inputBuffer.getChannelData(0);
        let hasSignal = false;
        for (let i = 0; i < inputData.length; i++) {
          if (Math.abs(inputData[i]) > 0.001) { hasSignal = true; break; }
        }
        if (!hasSignal) return;
        const base64 = float32ToPcm16Base64(inputData);
        send({ type: "input_audio_chunk", data: { audioBase64: base64 } });
        audioChunksSentRef.current++;
      };

      source.connect(processor);
      processor.connect(ctx.destination);
      recordingStartedAtRef.current = Date.now();
      setIsRecording(true);
      console.log("[VoiceLive] Recording started (continuous)");
    } catch (err) {
      console.error("[VoiceLive] Mic access error", err);
      isRecordingRef.current = false;
      setError("No se pudo acceder al micrófono");
    }
  }, [send, disconnectMicNodes]);

  // ── Stop recording & commit ──────────────────────────────────────────

  const stopRecording = useCallback(() => {
    isRecordingRef.current = false;
    disconnectMicNodes();
    setIsRecording(false);

    const elapsed = Date.now() - recordingStartedAtRef.current;
    console.log(`[VoiceLive] Recording stopped, chunks: ${audioChunksSentRef.current}, ${elapsed}ms`);

    if (audioChunksSentRef.current === 0 || elapsed < 300) {
      console.warn("[VoiceLive] Recording too short — skipping commit");
      return;
    }

    if (responseInProgressRef.current) {
      console.log("[VoiceLive] Previous response active — cancelling and queuing");
      send({ type: "cancel_response" });
      playbackQueueRef.current = [];
      isPlayingRef.current = false;
      setIsPlaying(false);
      pendingCommitRef.current = true;

      if (cancelTimeoutRef.current) clearTimeout(cancelTimeoutRef.current);
      cancelTimeoutRef.current = setTimeout(() => {
        if (pendingCommitRef.current) {
          console.warn("[VoiceLive] Timeout — force sending");
          pendingCommitRef.current = false;
          responseInProgressRef.current = false;
          send({ type: "commit_audio" });
          send({ type: "request_response" });
          responseInProgressRef.current = true;
        }
      }, 3000);
    } else {
      console.log("[VoiceLive] Sending commit_audio + request_response");
      send({ type: "commit_audio" });
      send({ type: "request_response" });
      responseInProgressRef.current = true;
    }
  }, [send, disconnectMicNodes]);

  // ── Toggle (click to start / click to stop) ─────────────────────────

  const toggleRecording = useCallback(() => {
    if (isRecordingRef.current) {
      stopRecording();
    } else {
      startRecording();
    }
  }, [startRecording, stopRecording]);

  // ── Cancel response ──────────────────────────────────────────────────

  const cancelResponse = useCallback(() => {
    send({ type: "cancel_response" });
    playbackQueueRef.current = [];
    isPlayingRef.current = false;
    setIsPlaying(false);
    visemeStore.reset();
  }, [send]);

  // ── Cleanup on unmount ───────────────────────────────────────────────

  useEffect(() => {
    return () => {
      // eslint-disable-next-line react-hooks/exhaustive-deps
      disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return {
    status,
    isRecording,
    isPlaying,
    transcript,
    error,
    connect,
    disconnect,
    toggleRecording,
    cancelResponse,
  };
}

import React, { useCallback } from "react";
import { useVoiceLive, ConnectionStatus } from "../hooks/useVoiceLive";

interface VoiceLivePanelProps {
  apiBaseUrl?: string;
}

const STATUS_LABELS: Record<ConnectionStatus, string> = {
  idle: "Desconectado",
  connecting: "Conectando…",
  connected: "Conectado",
  error: "Error",
};

const STATUS_COLORS: Record<ConnectionStatus, string> = {
  idle: "#888",
  connecting: "#f0ad4e",
  connected: "#5cb85c",
  error: "#d9534f",
};

export const VoiceLivePanel: React.FC<VoiceLivePanelProps> = ({
  apiBaseUrl,
}) => {
  const {
    status,
    isRecording,
    isPlaying,
    transcript,
    error,
    connect,
    disconnect,
    toggleRecording,
    cancelResponse,
  } = useVoiceLive({ apiBaseUrl });

  const isConnected = status === "connected";

  const handleToggle = useCallback(() => {
    if (isConnected) toggleRecording();
  }, [isConnected, toggleRecording]);

  return (
    <div style={styles.container}>
      {/* ── Header ─────────────────────────────────── */}
      <div style={styles.header}>
        <span
          style={{
            ...styles.statusDot,
            backgroundColor: STATUS_COLORS[status],
          }}
        />
        <span style={styles.statusLabel}>{STATUS_LABELS[status]}</span>

        {status === "idle" || status === "error" ? (
          <button style={styles.connectBtn} onClick={connect}>
            Conectar
          </button>
        ) : (
          <button style={styles.disconnectBtn} onClick={disconnect}>
            Desconectar
          </button>
        )}
      </div>

      {/* ── Error ──────────────────────────────────── */}
      {error && <div style={styles.error}>{error}</div>}

      {/* ── Mic toggle ─────────────────────────────── */}
      {isConnected && (
        <div style={styles.listenArea}>
          <button
            style={{
              ...styles.listenBtn,
              ...(isRecording ? styles.listenBtnActive : {}),
            }}
            onClick={handleToggle}
          >
            {isRecording ? "🎙️ Escuchando…" : "🎤 Iniciar escucha"}
          </button>

          {isPlaying && (
            <div style={styles.playingRow}>
              <span style={styles.playingIndicator}>▶ Reproduciendo…</span>
              <button style={styles.cancelBtn} onClick={cancelResponse}>
                Cancelar
              </button>
            </div>
          )}
        </div>
      )}

      {/* ── Transcript ─────────────────────────────── */}
      {transcript && (
        <div style={styles.transcript}>
          <strong>Respuesta:</strong>
          <p style={{ margin: "4px 0 0" }}>{transcript}</p>
        </div>
      )}
    </div>
  );
};

// ── Inline styles ──────────────────────────────────────────────────────

const styles: Record<string, React.CSSProperties> = {
  container: {
    position: "fixed",
    bottom: 24,
    right: 24,
    width: 340,
    background: "rgba(20, 20, 30, 0.92)",
    backdropFilter: "blur(12px)",
    borderRadius: 16,
    padding: 20,
    color: "#eee",
    fontFamily: "'Segoe UI', system-ui, sans-serif",
    fontSize: 14,
    boxShadow: "0 8px 32px rgba(0,0,0,0.45)",
    zIndex: 9999,
    display: "flex",
    flexDirection: "column",
    gap: 14,
  },
  header: {
    display: "flex",
    alignItems: "center",
    gap: 8,
  },
  statusDot: {
    width: 10,
    height: 10,
    borderRadius: "50%",
    display: "inline-block",
    flexShrink: 0,
  },
  statusLabel: {
    flex: 1,
    fontWeight: 600,
  },
  connectBtn: {
    background: "#5cb85c",
    color: "#fff",
    border: "none",
    borderRadius: 8,
    padding: "6px 14px",
    cursor: "pointer",
    fontWeight: 600,
    fontSize: 13,
  },
  disconnectBtn: {
    background: "#d9534f",
    color: "#fff",
    border: "none",
    borderRadius: 8,
    padding: "6px 14px",
    cursor: "pointer",
    fontWeight: 600,
    fontSize: 13,
  },
  error: {
    background: "rgba(217,83,79,0.2)",
    border: "1px solid #d9534f",
    borderRadius: 8,
    padding: "8px 12px",
    fontSize: 13,
    color: "#f99",
  },
  listenArea: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: 10,
  },
  listenBtn: {
    width: 180,
    height: 180,
    borderRadius: "50%",
    borderWidth: 3,
    borderStyle: "solid",
    borderColor: "rgba(255,255,255,0.15)",
    background: "rgba(255,255,255,0.08)",
    color: "#ddd",
    fontSize: 15,
    fontWeight: 600,
    cursor: "pointer",
    transition: "all 0.15s ease",
    userSelect: "none" as const,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    textAlign: "center" as const,
  },
  listenBtnActive: {
    background: "rgba(92,184,92,0.35)",
    borderColor: "#5cb85c",
    color: "#fff",
    transform: "scale(1.06)",
  },
  playingRow: {
    display: "flex",
    alignItems: "center",
    gap: 10,
  },
  playingIndicator: {
    color: "#5bc0de",
    fontWeight: 600,
    fontSize: 13,
  },
  cancelBtn: {
    background: "transparent",
    border: "1px solid #d9534f",
    color: "#d9534f",
    borderRadius: 6,
    padding: "4px 10px",
    cursor: "pointer",
    fontSize: 12,
  },
  transcript: {
    background: "rgba(255,255,255,0.06)",
    borderRadius: 10,
    padding: "10px 14px",
    maxHeight: 150,
    overflowY: "auto" as const,
    fontSize: 13,
    lineHeight: 1.5,
  },
};

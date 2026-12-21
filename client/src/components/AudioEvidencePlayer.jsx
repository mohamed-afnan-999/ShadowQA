import React, { useEffect, useRef, useState } from 'react';

const SPEEDS = [1, 1.25, 1.5];
const WAVE_BARS = [
  28, 52, 40, 74, 34, 62, 85, 48, 30, 68, 90, 56, 42, 78, 36, 60,
  82, 44, 26, 66, 74, 50, 38, 88, 64, 46, 70, 32, 58, 80, 42, 54,
];

export function formatTimestamp(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export default function AudioEvidencePlayer({ audioUrl, seekRequest, onTimeUpdate }) {
  const audioRef = useRef(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [speed, setSpeed] = useState(1);

  useEffect(() => {
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
  }, [audioUrl]);

  useEffect(() => {
    if (!seekRequest || !Number.isFinite(seekRequest.time)) return;
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = Math.max(0, seekRequest.time);
    setCurrentTime(audio.currentTime);
    if (seekRequest.autoPlay && typeof audio.play === 'function') {
      Promise.resolve(audio.play()).then(() => setIsPlaying(true)).catch(() => {});
    }
  }, [seekRequest]);

  const togglePlay = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (isPlaying) {
      audio.pause();
      setIsPlaying(false);
    } else if (typeof audio.play === 'function') {
      Promise.resolve(audio.play()).then(() => setIsPlaying(true)).catch(() => {});
    }
  };

  const handleSpeedChange = (nextSpeed) => {
    setSpeed(nextSpeed);
    if (audioRef.current) {
      audioRef.current.playbackRate = nextSpeed;
    }
  };

  const handleScrub = (e) => {
    const nextTime = Number(e.target.value);
    if (audioRef.current) {
      audioRef.current.currentTime = nextTime;
    }
    setCurrentTime(nextTime);
    onTimeUpdate?.(nextTime);
  };

  if (!audioUrl) {
    return (
      <div
        className="rounded-[var(--radius-sm)] border px-4 py-3 text-[13px]"
        style={{
          backgroundColor: 'var(--surface-alt)',
          borderColor: 'var(--border)',
          color: 'var(--ink-muted)',
        }}
      >
        Audio playback is available for locally uploaded files. Remote or historical records display transcript evidence below.
      </div>
    );
  }

  const progress = duration > 0 ? (currentTime / duration) * 100 : 0;

  return (
    <div
      className="rounded-[var(--radius-sm)] border p-4"
      style={{
        backgroundColor: 'var(--surface-alt)',
        borderColor: 'var(--border)',
      }}
    >
      <audio
        ref={audioRef}
        src={audioUrl}
        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration || 0)}
        onTimeUpdate={(e) => {
          const t = e.currentTarget.currentTime || 0;
          setCurrentTime(t);
          onTimeUpdate?.(t);
        }}
        onEnded={() => setIsPlaying(false)}
      />

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={togglePlay}
          aria-label={isPlaying ? 'Pause audio' : 'Play audio'}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white transition hover:bg-[var(--brand-hover)]"
          style={{ backgroundColor: 'var(--brand)' }}
        >
          {isPlaying ? '❚❚' : '▶'}
        </button>

        <div className="min-w-0 flex-1">
          <div className="mb-1.5 flex h-8 items-end gap-1" aria-hidden="true">
            {WAVE_BARS.map((height, i) => {
              const barPct = ((i + 1) / WAVE_BARS.length) * 100;
              const active = barPct <= progress;
              return (
                <span
                  key={i}
                  className="flex-1 rounded-full transition-colors"
                  style={{
                    height: `${height}%`,
                    backgroundColor: active ? 'var(--brand)' : 'var(--border)',
                  }}
                />
              );
            })}
          </div>
          <input
            type="range"
            aria-label="Seek audio position"
            min={0}
            max={duration || 100}
            step={0.1}
            value={currentTime}
            onChange={handleScrub}
            className="w-full cursor-pointer accent-[var(--brand)]"
          />
        </div>

        <div className="flex items-center gap-2">
          <span className="font-numeric text-xs" style={{ color: 'var(--ink-muted)' }}>
            {formatTimestamp(currentTime)} / {formatTimestamp(duration)}
          </span>
          <div
            className="flex rounded-[var(--radius-sm)] border p-0.5"
            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface)' }}
          >
            {SPEEDS.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => handleSpeedChange(s)}
                aria-pressed={speed === s}
                className="font-numeric rounded px-2 py-0.5 text-xs font-medium transition"
                style={
                  speed === s
                    ? { backgroundColor: 'var(--brand)', color: '#FFFFFF' }
                    : { color: 'var(--ink-muted)' }
                }
              >
                {s}x
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

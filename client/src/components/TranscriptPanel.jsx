import React, { useEffect, useRef } from 'react';
import { formatTimestamp } from './AudioEvidencePlayer';

export default function TranscriptPanel({
  segments = [],
  highlightedTime = null,
  onSelectTime,
}) {
  const lineRefs = useRef([]);

  const activeIndex = Number.isFinite(highlightedTime)
    ? segments.findIndex(
        (seg, idx) =>
          highlightedTime >= seg.start &&
          (highlightedTime <= seg.end || idx === segments.length - 1)
      )
    : -1;

  useEffect(() => {
    if (activeIndex >= 0 && lineRefs.current[activeIndex]) {
      lineRefs.current[activeIndex].scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
      });
    }
  }, [activeIndex]);

  if (!segments || segments.length === 0) {
    return (
      <div
        className="rounded-[var(--radius-sm)] border p-4 text-[13px]"
        style={{
          borderColor: 'var(--border)',
          backgroundColor: 'var(--surface-alt)',
          color: 'var(--ink-muted)',
        }}
      >
        No timestamped transcript segments were returned for this recording.
      </div>
    );
  }

  return (
    <div
      className="max-h-72 space-y-2 overflow-y-auto rounded-[var(--radius-sm)] border p-3"
      style={{
        borderColor: 'var(--border)',
        backgroundColor: 'var(--surface)',
      }}
      aria-label="Timestamped transcript"
    >
      {segments.map((seg, idx) => {
        const isHighlighted = idx === activeIndex;
        return (
          <button
            key={`${seg.start}-${idx}`}
            ref={(el) => {
              lineRefs.current[idx] = el;
            }}
            type="button"
            onClick={() => onSelectTime?.(seg.start)}
            className="flex w-full items-start gap-3 rounded-[var(--radius-sm)] p-2.5 text-left transition hover:bg-[var(--surface-alt)] focus:outline-none focus:ring-2 focus:ring-[var(--brand)]"
            style={{
              backgroundColor: isHighlighted ? 'var(--warn-tint)' : 'transparent',
            }}
          >
            <span
              className="font-numeric mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-xs font-medium"
              style={{
                backgroundColor: 'var(--surface-alt)',
                color: 'var(--ink-muted)',
              }}
            >
              {formatTimestamp(seg.start)}
            </span>
            <div className="min-w-0 flex-1">
              <span
                className="mr-2 text-xs font-semibold"
                style={{ color: 'var(--brand)' }}
              >
                {seg.speaker || 'Agent'}
              </span>
              <span className="text-sm leading-relaxed" style={{ color: 'var(--ink)' }}>
                {seg.text}
              </span>
            </div>
          </button>
        );
      })}
    </div>
  );
}

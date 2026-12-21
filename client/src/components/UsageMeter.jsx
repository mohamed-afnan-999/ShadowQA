import React, { useEffect, useState } from 'react';
import axios from 'axios';

const API_BASE = 'http://localhost:3001';

export default function UsageMeter() {
  const [usage, setUsage] = useState({
    freeCallsRemaining: 50,
    minutesUsed: 0,
    planLimit: 2000,
    isEstimated: true,
  });

  useEffect(() => {
    let active = true;
    axios
      .get(`${API_BASE}/api/usage`, { timeout: 5000 })
      .then((res) => {
        if (active && res?.data) {
          setUsage(res.data);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const pct = usage.planLimit > 0 ? Math.min(100, Math.round((usage.minutesUsed / usage.planLimit) * 100)) : 0;
  const overLimit = usage.planLimit > 0 && usage.minutesUsed >= usage.planLimit;

  return (
    <div className="space-y-3">
      {overLimit && (
        <div
          role="status"
          className="rounded-[var(--radius-sm)] border px-4 py-2.5 text-sm"
          style={{
            backgroundColor: 'var(--warn-tint)',
            borderColor: 'var(--warn)',
            color: 'var(--warn)',
          }}
        >
          You&apos;ve used your plan&apos;s minutes. You can keep using ShadowQA; extra minutes are billed at the overage rate.
        </div>
      )}

      <div
        className="flex flex-wrap items-center justify-between gap-4 border px-4 py-2.5 text-xs"
        style={{
          backgroundColor: 'var(--surface)',
          borderColor: 'var(--border)',
          borderRadius: 'var(--radius-sm)',
        }}
      >
        <div className="flex items-center gap-3">
          <span style={{ color: 'var(--ink-muted)' }}>Audible minutes:</span>
          <div className="h-2 w-28 overflow-hidden rounded-full" style={{ backgroundColor: 'var(--surface-alt)' }}>
            <div
              className="h-full rounded-full"
              style={{ width: `${pct}%`, backgroundColor: overLimit ? 'var(--warn)' : 'var(--brand)' }}
            />
          </div>
          <span className="font-numeric font-medium" style={{ color: 'var(--ink)' }}>
            {Number(usage?.minutesUsed || 0).toLocaleString()} / {Number(usage?.planLimit || 2000).toLocaleString()} min
          </span>
        </div>

        <div className="flex items-center gap-2">
          <span style={{ color: 'var(--ink-muted)' }}>Free calls remaining:</span>
          <span className="font-numeric font-medium" style={{ color: 'var(--brand)' }}>
            {usage.freeCallsRemaining}
          </span>
        </div>
      </div>
    </div>
  );
}

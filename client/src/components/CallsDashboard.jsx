import React, { useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { MOCK_AUDITS } from '../data/mockAudits';

const API_BASE = 'http://localhost:3001';

function normalizeDbAudit(doc) {
  const report = Array.isArray(doc.report) ? doc.report : [];
  const flagged = report.filter(
    (item) => item?.status === 'FAIL' || item?.status === 'INSUFFICIENT_EVIDENCE'
  );
  return {
    _id: doc._id,
    isDemo: false,
    recruiterName: doc.recruiter || 'Unknown',
    sourceLabel: doc.source_api || 'Recorded Call',
    auditDate: doc.audit_date || new Date().toISOString(),
    overallScore: doc.overall_score || 'PASS',
    compliancePercent: Number.isFinite(doc.compliance_percent) ? doc.compliance_percent : 0,
    reportSummary: doc.report_summary || '',
    complianceReport: report,
    flaggedIssues: flagged,
    transcriptSegments: Array.isArray(doc.transcript_segments) ? doc.transcript_segments : [],
  };
}

function Sparkline({ values = [] }) {
  if (values.length < 2) {
    return <span className="text-xs" style={{ color: 'var(--ink-muted)' }}>—</span>;
  }
  const w = 88;
  const h = 24;
  const min = Math.min(...values, 0);
  const max = Math.max(...values, 100);
  const range = max - min || 1;
  const points = values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * w;
      const y = h - ((v - min) / range) * (h - 4) - 2;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return (
    <svg width={w} height={h} aria-label="Score trend sparkline">
      <polyline
        fill="none"
        stroke="var(--brand)"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={points}
      />
    </svg>
  );
}

export default function CallsDashboard({ onOpenCall }) {
  const [calls, setCalls] = useState([]);
  const [isDemo, setIsDemo] = useState(false);
  const [loading, setLoading] = useState(true);
  const [subTab, setSubTab] = useState('calls'); // 'calls' | 'agents'
  const [search, setSearch] = useState('');
  const [verdictFilter, setVerdictFilter] = useState('ALL');
  const [sortBy, setSortBy] = useState('date_desc');

  useEffect(() => {
    let active = true;
    const load = async () => {
      setLoading(true);
      try {
        const res = await axios.get(`${API_BASE}/api/audits`, { timeout: 5000 });
        if (!active) return;
        if (Array.isArray(res.data) && res.data.length > 0) {
          setCalls(res.data.map(normalizeDbAudit));
          setIsDemo(false);
        } else {
          setCalls(MOCK_AUDITS);
          setIsDemo(true);
        }
      } catch {
        if (!active) return;
        setCalls(MOCK_AUDITS);
        setIsDemo(true);
      } finally {
        if (active) setLoading(false);
      }
    };
    load();
    return () => {
      active = false;
    };
  }, []);

  const summary = useMemo(() => {
    const total = calls.length;
    const avgScore = total
      ? Math.round(calls.reduce((acc, c) => acc + (c.compliancePercent || 0), 0) / total)
      : 0;
    const passCount = calls.filter((c) => c.overallScore === 'PASS').length;
    const passRate = total ? Math.round((passCount / total) * 100) : 0;

    const failCounts = {};
    for (const c of calls) {
      for (const issue of c.flaggedIssues || []) {
        failCounts[issue.checkpoint] = (failCounts[issue.checkpoint] || 0) + 1;
      }
    }
    const topFailed = Object.entries(failCounts).sort((a, b) => b[1] - a[1])[0]?.[0] || 'None';
    return { total, avgScore, passRate, topFailed };
  }, [calls]);

  const filteredCalls = useMemo(() => {
    const q = search.trim().toLowerCase();
    return calls
      .filter((c) => {
        if (verdictFilter !== 'ALL' && c.overallScore !== verdictFilter) return false;
        if (!q) return true;
        return (
          c.recruiterName.toLowerCase().includes(q) ||
          c.sourceLabel.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        if (sortBy === 'score_desc') return (b.compliancePercent || 0) - (a.compliancePercent || 0);
        if (sortBy === 'score_asc') return (a.compliancePercent || 0) - (b.compliancePercent || 0);
        if (sortBy === 'agent_asc') return a.recruiterName.localeCompare(b.recruiterName);
        return new Date(b.auditDate) - new Date(a.auditDate);
      });
  }, [calls, search, verdictFilter, sortBy]);

  const agents = useMemo(() => {
    const map = new Map();
    for (const c of calls) {
      const name = c.recruiterName || 'Unknown';
      if (!map.has(name)) map.set(name, []);
      map.get(name).push(c);
    }
    return Array.from(map.entries()).map(([name, list]) => {
      const avg = Math.round(list.reduce((a, b) => a + (b.compliancePercent || 0), 0) / list.length);
      const failMap = {};
      for (const item of list) {
        for (const f of item.flaggedIssues || []) {
          failMap[f.checkpoint] = (failMap[f.checkpoint] || 0) + 1;
        }
      }
      const mostFailed = Object.entries(failMap).sort((a, b) => b[1] - a[1])[0]?.[0] || 'None';
      const trend = [...list]
        .sort((a, b) => new Date(a.auditDate) - new Date(b.auditDate))
        .map((x) => x.compliancePercent || 0);
      return { name, count: list.length, avg, mostFailed, trend };
    });
  }, [calls]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-[13px] font-medium" style={{ color: 'var(--ink-muted)' }}>
            Historical performance
          </p>
          <h1 className="font-editorial text-2xl font-medium sm:text-3xl" style={{ color: 'var(--ink)' }}>
            Calls &amp; Agents
          </h1>
        </div>
        {isDemo && (
          <span
            className="rounded-full border px-3 py-1 text-xs font-medium"
            style={{
              borderColor: 'var(--warn)',
              backgroundColor: 'var(--warn-tint)',
              color: 'var(--warn)',
            }}
          >
            Demo data (database offline or empty)
          </span>
        )}
      </div>

      {/* Top Summary Row */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[
          { label: 'Total calls audited', value: summary.total, mono: true },
          { label: 'Average score', value: `${summary.avgScore}%`, mono: true },
          { label: 'Pass rate', value: `${summary.passRate}%`, mono: true },
          { label: 'Most-failed rule', value: summary.topFailed, mono: false },
        ].map((stat) => (
          <div
            key={stat.label}
            className="border p-5"
            style={{
              backgroundColor: 'var(--surface)',
              borderColor: 'var(--border)',
              borderRadius: 'var(--radius-md)',
              boxShadow: 'var(--shadow)',
            }}
          >
            <p className="text-[13px]" style={{ color: 'var(--ink-muted)' }}>
              {stat.label}
            </p>
            <p
              className={`mt-1 text-xl font-medium ${stat.mono ? 'font-numeric' : 'font-editorial'}`}
              style={{ color: 'var(--ink)' }}
            >
              {stat.value}
            </p>
          </div>
        ))}
      </div>

      {/* Sub-tabs: Calls vs Agents */}
      <div
        role="tablist"
        aria-label="Dashboard view"
        className="inline-flex rounded-[var(--radius-sm)] p-1"
        style={{ backgroundColor: 'var(--surface-alt)' }}
      >
        {[
          { id: 'calls', label: 'Calls' },
          { id: 'agents', label: 'Agents' },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={subTab === tab.id}
            onClick={() => setSubTab(tab.id)}
            className="rounded-[6px] px-4 py-1.5 text-sm font-medium transition"
            style={
              subTab === tab.id
                ? { backgroundColor: 'var(--surface)', color: 'var(--ink)', boxShadow: '0 1px 2px rgba(0,0,0,0.06)' }
                : { color: 'var(--ink-muted)' }
            }
          >
            {tab.label}
          </button>
        ))}
      </div>

      {loading ? (
        <div
          className="border p-8 text-center text-sm"
          style={{
            backgroundColor: 'var(--surface)',
            borderColor: 'var(--border)',
            borderRadius: 'var(--radius-md)',
            color: 'var(--ink-muted)',
          }}
        >
          Loading audited calls...
        </div>
      ) : subTab === 'calls' ? (
        <div
          className="border p-6"
          style={{
            backgroundColor: 'var(--surface)',
            borderColor: 'var(--border)',
            borderRadius: 'var(--radius-md)',
            boxShadow: 'var(--shadow)',
          }}
        >
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search agent or file..."
              aria-label="Search audited calls"
              className="min-w-[200px] flex-1 rounded-[var(--radius-sm)] border px-3 py-2 text-sm outline-none"
              style={{
                backgroundColor: 'var(--surface)',
                borderColor: 'var(--border)',
                color: 'var(--ink)',
              }}
            />
            <select
              aria-label="Filter by verdict"
              value={verdictFilter}
              onChange={(e) => setVerdictFilter(e.target.value)}
              className="rounded-[var(--radius-sm)] border px-3 py-2 text-sm outline-none"
              style={{
                backgroundColor: 'var(--surface)',
                borderColor: 'var(--border)',
                color: 'var(--ink)',
              }}
            >
              <option value="ALL">All verdicts</option>
              <option value="PASS">Pass</option>
              <option value="INSUFFICIENT_EVIDENCE">Insufficient</option>
              <option value="FAIL">Fail</option>
            </select>
            <select
              aria-label="Sort calls"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              className="rounded-[var(--radius-sm)] border px-3 py-2 text-sm outline-none"
              style={{
                backgroundColor: 'var(--surface)',
                borderColor: 'var(--border)',
                color: 'var(--ink)',
              }}
            >
              <option value="date_desc">Newest first</option>
              <option value="score_desc">Highest score</option>
              <option value="score_asc">Lowest score</option>
              <option value="agent_asc">Agent A–Z</option>
            </select>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr
                  className="border-b text-[13px] font-medium"
                  style={{ borderColor: 'var(--border)', color: 'var(--ink-muted)' }}
                >
                  <th className="py-2.5 pr-4">Date</th>
                  <th className="py-2.5 pr-4">Agent</th>
                  <th className="py-2.5 pr-4">File</th>
                  <th className="py-2.5 pr-4">Score</th>
                  <th className="py-2.5 pr-4">Verdict</th>
                  <th className="py-2.5 text-right">Flagged</th>
                </tr>
              </thead>
              <tbody>
                {filteredCalls.map((call) => (
                  <tr
                    key={call._id}
                    onClick={() => onOpenCall?.(call)}
                    className="cursor-pointer border-b transition hover:bg-[var(--surface-alt)]"
                    style={{ borderColor: 'var(--border)' }}
                  >
                    <td className="font-numeric py-3 pr-4 text-xs" style={{ color: 'var(--ink-muted)' }}>
                      {new Date(call.auditDate).toLocaleDateString()}
                    </td>
                    <td className="py-3 pr-4 font-medium" style={{ color: 'var(--ink)' }}>
                      {call.recruiterName}
                    </td>
                    <td className="py-3 pr-4 text-xs" style={{ color: 'var(--ink-muted)' }}>
                      {call.sourceLabel}
                    </td>
                    <td className="font-numeric py-3 pr-4 font-medium" style={{ color: 'var(--ink)' }}>
                      {call.compliancePercent}%
                    </td>
                    <td className="py-3 pr-4">
                      <span
                        className="rounded-full px-2.5 py-0.5 text-xs font-medium"
                        style={
                          call.overallScore === 'PASS'
                            ? { backgroundColor: 'var(--pass-tint)', color: 'var(--pass)' }
                            : call.overallScore === 'FAIL'
                            ? { backgroundColor: 'var(--fail-tint)', color: 'var(--fail)' }
                            : { backgroundColor: 'var(--warn-tint)', color: 'var(--warn)' }
                        }
                      >
                        {call.overallScore === 'PASS'
                          ? 'Pass'
                          : call.overallScore === 'FAIL'
                          ? 'Fail'
                          : 'Insufficient'}
                      </span>
                    </td>
                    <td className="font-numeric py-3 text-right" style={{ color: 'var(--ink)' }}>
                      {call.flaggedIssues?.length || 0}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {agents.map((ag) => (
            <div
              key={ag.name}
              className="border p-5"
              style={{
                backgroundColor: 'var(--surface)',
                borderColor: 'var(--border)',
                borderRadius: 'var(--radius-md)',
                boxShadow: 'var(--shadow)',
              }}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="font-editorial text-lg font-medium" style={{ color: 'var(--ink)' }}>
                    {ag.name}
                  </h3>
                  <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                    {ag.count} {ag.count === 1 ? 'call' : 'calls'} audited
                  </p>
                </div>
                <span className="font-numeric text-lg font-medium" style={{ color: 'var(--brand)' }}>
                  {ag.avg}%
                </span>
              </div>
              <div className="mt-4 flex items-center justify-between border-t pt-3" style={{ borderColor: 'var(--border)' }}>
                <div className="min-w-0 pr-2">
                  <p className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    Most-failed rule
                  </p>
                  <p className="truncate text-xs font-medium" style={{ color: 'var(--ink)' }}>
                    {ag.mostFailed}
                  </p>
                </div>
                <Sparkline values={ag.trend} />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

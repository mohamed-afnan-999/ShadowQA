import React, { useState, useEffect, useRef, useCallback } from 'react';
import './App.css';
import axios from 'axios';
import ReactMarkdown from 'react-markdown';
import QAChecklistAdmin, { SeverityPill } from './QAChecklistAdmin';
import LandingPage from './pages/LandingPage';
import AudioEvidencePlayer, { formatTimestamp } from './components/AudioEvidencePlayer';
import TranscriptPanel from './components/TranscriptPanel';
import CallsDashboard from './components/CallsDashboard';
import UsageMeter from './components/UsageMeter';
import { API_BASE, WAITLIST_ONLY } from './config/landingConfig';

const ACCEPTED_EXT = ['.mp3', '.wav', '.m4a', '.ogg', '.webm'];
const MAX_FILE_MB = 30;

function generateRunId() {
  if (typeof window !== 'undefined' && window.crypto?.randomUUID) {
    return window.crypto.randomUUID();
  }
  return `run-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function hasValidExt(name) {
  const lower = String(name || '').toLowerCase();
  return ACCEPTED_EXT.some((ext) => lower.endsWith(ext));
}

function formatSize(bytes) {
  if (bytes > 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function isStudioPath() {
  if (typeof window === 'undefined') return false;
  const path = window.location.pathname || '/';
  return path === '/studio' || path.startsWith('/studio/');
}

function ShadowQALogo({ className = 'h-8 w-8' }) {
  return (
    <svg viewBox="0 0 48 48" className={className} role="img" aria-label="ShadowQA logo">
      <g stroke="var(--brand)" strokeWidth="2.4" strokeLinecap="round" fill="none">
        <path d="M22 30v4M26 26v12M30 22v18M34 27v8" opacity="0.95" />
        <path d="M36.5 31.5l3 3 6-7" strokeWidth="2.8" />
      </g>
      <rect x="6" y="4" width="18" height="32" rx="4" fill="var(--ink)" />
      <rect x="9" y="8.5" width="12" height="21" rx="1.5" fill="var(--surface)" />
      <rect x="12.5" y="5.8" width="5" height="1.2" rx="0.6" fill="var(--surface)" />
      <circle cx="15" cy="32.6" r="1.3" fill="var(--surface)" />
      <path d="M11 19h1.5M13.5 16.5v5M16 15v8M18.5 17.5v3" stroke="var(--brand)" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function ScoreRing({ value, size = 76 }) {
  const safeVal = Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0;
  const r = (size - 10) / 2;
  const c = 2 * Math.PI * r;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} stroke="var(--border)" strokeWidth="7" fill="none" />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          stroke="var(--brand)"
          strokeWidth="7"
          fill="none"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - safeVal / 100)}
        />
      </svg>
    </div>
  );
}

function StatusBadge({ status }) {
  const styles = {
    PASS: { label: 'Pass', backgroundColor: 'var(--pass-tint)', color: 'var(--pass)' },
    FAIL: { label: 'Fail', backgroundColor: 'var(--fail-tint)', color: 'var(--fail)' },
    INSUFFICIENT_EVIDENCE: { label: 'Insufficient', backgroundColor: 'var(--warn-tint)', color: 'var(--warn)' },
    NOT_APPLICABLE: { label: 'N/A', backgroundColor: 'var(--surface-alt)', color: 'var(--ink-muted)' },
  };
  const cfg = styles[status] || styles.NOT_APPLICABLE;

  return (
    <span
      className="inline-flex items-center rounded-full px-3 py-0.5 text-xs font-medium"
      style={{ backgroundColor: cfg.backgroundColor, color: cfg.color }}
    >
      {cfg.label}
    </span>
  );
}

function StudioApp({ onOpenLanding, initialAudit = null }) {
  const [activeNav, setActiveNav] = useState('audit'); // 'audit' | 'calls'
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [uploadMode, setUploadMode] = useState('offline'); // 'offline' | 'drive'
  const [selectedFile, setSelectedFile] = useState(null);
  const [audioObjectUrl, setAudioObjectUrl] = useState(null);
  const [dragOver, setDragOver] = useState(false);
  const [fileError, setFileError] = useState('');

  const [driveInput, setDriveInput] = useState('');
  const [mcpStatus, setMcpStatus] = useState('offline');
  const [isProcessing, setIsProcessing] = useState(false);
  const [, setTelemetry] = useState([]);
  const [auditResult, setAuditResult] = useState(initialAudit);
  const [markdownFallback, setMarkdownFallback] = useState('');
  const [runError, setRunError] = useState('');
  const [expandedIdx, setExpandedIdx] = useState(0);
  const [intakeCollapsed, setIntakeCollapsed] = useState(Boolean(initialAudit));
  const [seekRequest, setSeekRequest] = useState(null);
  const [highlightedTime, setHighlightedTime] = useState(null);

  const fileInputRef = useRef(null);
  const runIdRef = useRef(generateRunId());
  const abortControllerRef = useRef(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    if (initialAudit) {
      setAuditResult(initialAudit);
      setMarkdownFallback('');
      setIntakeCollapsed(true);
      setActiveNav('audit');
    }
  }, [initialAudit]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      abortControllerRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!selectedFile || typeof URL.createObjectURL !== 'function') {
      setAudioObjectUrl(null);
      return undefined;
    }
    const url = URL.createObjectURL(selectedFile);
    setAudioObjectUrl(url);
    return () => {
      if (typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(url);
      }
    };
  }, [selectedFile]);

  // Background MCP Server health polling
  useEffect(() => {
    let active = true;
    const checkHealth = async () => {
      try {
        const response = await axios.get(`${API_BASE}/`, { timeout: 5000 });
        if (!active) return;
        const serverStatus = response?.data?.status;
        setMcpStatus(response?.status === 503 || serverStatus === 'degraded' ? 'degraded' : 'online');
      } catch (err) {
        if (!active) return;
        setMcpStatus(err?.response?.status === 503 || err?.response?.data?.status === 'degraded' ? 'degraded' : 'offline');
      }
    };

    setMcpStatus('connecting');
    checkHealth();
    const intervalId = setInterval(checkHealth, 30000);
    return () => {
      active = false;
      clearInterval(intervalId);
    };
  }, []);

  // Background SSE pipeline subscription scoped to runId
  useEffect(() => {
    const runId = runIdRef.current;
    const statusSource = new EventSource(`${API_BASE}/api/status?runId=${encodeURIComponent(runId)}`);
    statusSource.onmessage = (event) => {
      if (event?.data) setTelemetry((prev) => [...prev, event.data]);
    };
    statusSource.onerror = () => {
      if (statusSource.readyState === 2) statusSource.close();
    };
    return () => statusSource.close();
  }, []);

  const openLanding = () => {
    if (onOpenLanding) onOpenLanding();
  };

  const pickFile = useCallback((fileList) => {
    setFileError('');
    const file = fileList?.[0];
    if (!file) return;
    if (!hasValidExt(file.name)) {
      setFileError(`Unsupported format "${file.name}". Use .mp3, .wav, .m4a, .ogg, or .webm.`);
      return;
    }
    if (file.size > MAX_FILE_MB * 1024 * 1024) {
      setFileError(`"${file.name}" exceeds the ${MAX_FILE_MB} MB limit.`);
      return;
    }
    setSelectedFile(file);
  }, []);

  const handleJumpToEvidence = (timeSec) => {
    if (!Number.isFinite(timeSec)) return;
    setHighlightedTime(timeSec);
    setSeekRequest({ time: timeSec, autoPlay: true, nonce: Date.now() });
  };

  const handleRunAudit = async (e) => {
    if (e?.preventDefault) e.preventDefault();
    if (isProcessing) return;

    setRunError('');
    setAuditResult(null);
    setMarkdownFallback('');
    setTelemetry([]);
    setHighlightedTime(null);

    if (uploadMode === 'offline' && !selectedFile) {
      setFileError('Select or drop an audio file first.');
      return;
    }
    if (uploadMode === 'drive' && !driveInput.trim()) {
      setRunError('Enter a Google Drive link, API URL, or audit prompt.');
      return;
    }

    setIsProcessing(true);
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      if (uploadMode === 'offline') {
        const url = `${API_BASE}/api/audit-upload?runId=${encodeURIComponent(runIdRef.current)}&filename=${encodeURIComponent(selectedFile.name)}`;
        const response = await axios.post(url, selectedFile, {
          headers: { 'Content-Type': selectedFile.type || 'application/octet-stream' },
          timeout: 180000,
          signal: controller.signal,
        });
        const data = response?.data;
        if (!data?.structuredAudit) {
          setRunError('Server returned an empty audit payload.');
        } else {
          setAuditResult({ ...data.structuredAudit, sourceLabel: data.sourceLabel || selectedFile.name });
          setExpandedIdx(0);
          setIntakeCollapsed(true);
        }
      } else {
        const response = await axios.post(
          `${API_BASE}/api/orchestrate`,
          { prompt: driveInput.trim(), runId: runIdRef.current },
          { timeout: 120000, signal: controller.signal }
        );
        const data = response?.data;
        if (!data) {
          setRunError('LLM response is empty. Retry.');
        } else if (data.structuredAudit) {
          setAuditResult({ ...data.structuredAudit, sourceLabel: 'Google Drive / Remote Stream' });
          setExpandedIdx(0);
          setIntakeCollapsed(true);
        } else {
          setMarkdownFallback(data.summary || data.text || JSON.stringify(data, null, 2));
          setIntakeCollapsed(true);
        }
      }
    } catch (error) {
      if (error?.name === 'CanceledError' || error?.name === 'AbortError' || axios.isCancel?.(error)) {
        return;
      }
      setRunError(error?.response?.data?.error || error.message || 'Audit request failed.');
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      if (isMountedRef.current) {
        setIsProcessing(false);
      }
    }
  };

  const hasPopulatedResults = Boolean(auditResult || markdownFallback);
  const flaggedIssues = auditResult?.flaggedIssues || [];
  const checkpoints = auditResult?.complianceReport || [];

  const passCount = checkpoints.filter((c) => c.status === 'PASS').length;
  const insufficientCount = checkpoints.filter((c) => c.status === 'INSUFFICIENT_EVIDENCE').length;
  const failCount = checkpoints.filter((c) => c.status === 'FAIL').length;

  return (
    <div
      className="flex min-h-screen flex-col"
      style={{ backgroundColor: 'var(--bg)', color: 'var(--ink)' }}
    >
      {/* Top Header */}
      <header
        className="sticky top-0 z-30 border-b"
        style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}
      >
        <div className="flex h-16 items-center justify-between px-4 sm:px-8">
          <div className="flex items-center gap-6">
            <div className="flex items-center gap-2.5">
              <ShadowQALogo />
              <span className="font-editorial text-xl font-semibold" style={{ color: 'var(--ink)' }}>
                Shadow<span style={{ color: 'var(--brand)' }}>QA</span>
              </span>
              <span className="hidden pl-1 text-[13px] sm:inline" style={{ color: 'var(--ink-muted)' }}>
                Compliance Audit
              </span>
            </div>

            <nav aria-label="Main navigation" className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setActiveNav('audit')}
                className="rounded-[var(--radius-sm)] px-3 py-1.5 text-sm font-medium transition"
                style={
                  activeNav === 'audit'
                    ? { backgroundColor: 'var(--surface)', color: 'var(--brand)', boxShadow: '0 1px 2px rgba(0,0,0,0.05)' }
                    : { color: 'var(--ink-muted)' }
                }
              >
                Audit
              </button>
              <button
                type="button"
                onClick={() => setActiveNav('calls')}
                className="rounded-[var(--radius-sm)] px-3 py-1.5 text-sm font-medium transition"
                style={
                  activeNav === 'calls'
                    ? { backgroundColor: 'var(--surface)', color: 'var(--brand)', boxShadow: '0 1px 2px rgba(0,0,0,0.05)' }
                    : { color: 'var(--ink-muted)' }
                }
              >
                Calls
              </button>
            </nav>
          </div>

          <button
            type="button"
            onClick={openLanding}
            className="rounded-[var(--radius-sm)] border bg-transparent px-3.5 py-1.5 text-sm font-medium transition hover:bg-[var(--surface-alt)]"
            style={{ borderColor: 'var(--border)', color: 'var(--ink)' }}
          >
            Landing Page
          </button>
        </div>
      </header>

      {/* Main Body */}
      <div className="relative flex flex-1 overflow-hidden">
        {/* Dynamic Checklist Sidebar */}
        {activeNav === 'audit' && (
          <>
            <aside
              aria-label="Dynamic Checklist Sidebar"
              className={`relative shrink-0 border-r transition-all duration-200 ${
                sidebarOpen ? 'w-80 md:w-[380px]' : 'w-0 overflow-hidden border-r-0'
              }`}
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
            >
              <QAChecklistAdmin isCollapsed={!sidebarOpen} />
            </aside>

            <button
              type="button"
              onClick={() => setSidebarOpen((open) => !open)}
              aria-label={sidebarOpen ? 'Collapse checklist sidebar' : 'Expand checklist sidebar'}
              className="z-20 flex h-12 w-6 shrink-0 items-center justify-center self-center rounded-r-[var(--radius-sm)] border border-l-0 transition hover:bg-[var(--surface-alt)]"
              style={{
                backgroundColor: 'var(--surface)',
                borderColor: 'var(--border)',
                color: 'var(--brand)',
              }}
              title={sidebarOpen ? 'Collapse Checklist' : 'Expand Checklist'}
            >
              <span className="text-sm font-semibold">{sidebarOpen ? '‹' : '›'}</span>
            </button>
          </>
        )}

        {/* Right Workspace Canvas */}
        <main className="flex flex-1 flex-col overflow-y-auto px-4 pb-12 pt-8 sm:px-8">
          <div className="mb-6">
            <UsageMeter />
          </div>
          {activeNav === 'calls' ? (
            <CallsDashboard
              onOpenCall={(call) => {
                setAuditResult(call);
                setMarkdownFallback('');
                setIntakeCollapsed(true);
                setActiveNav('audit');
              }}
            />
          ) : (
            <div className="space-y-6">
              {/* Collapsible File Upload / Intake */}
              {hasPopulatedResults && intakeCollapsed ? (
                <div
                  className="flex flex-wrap items-center justify-between gap-3 border px-5 py-3.5 transition-all duration-200 ease-out"
                  style={{
                    backgroundColor: 'var(--surface)',
                    borderColor: 'var(--border)',
                    borderRadius: 'var(--radius-md)',
                    boxShadow: 'var(--shadow)',
                  }}
                >
                  <div className="flex items-center gap-3">
                    <span className="text-[13px]" style={{ color: 'var(--ink-muted)' }}>
                      Audited file:
                    </span>
                    <span className="text-sm font-medium" style={{ color: 'var(--ink)' }}>
                      {auditResult?.sourceLabel || selectedFile?.name || 'Recording'}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setIntakeCollapsed(false)}
                      className="rounded-[var(--radius-sm)] border px-3.5 py-1.5 text-xs font-medium transition hover:bg-[var(--surface-alt)]"
                      style={{ borderColor: 'var(--border)', color: 'var(--ink)' }}
                    >
                      Run another audit
                    </button>
                    <button
                      type="button"
                      onClick={() => setIntakeCollapsed(false)}
                      aria-label="Expand file upload"
                      className="rounded-[var(--radius-sm)] px-2 py-1 text-sm"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      ▾
                    </button>
                  </div>
                </div>
              ) : (
                <section
                  aria-label="Audio intake"
                  className={`border p-6 transition-all duration-200 ease-out sm:p-8 ${
                    hasPopulatedResults ? '' : 'mx-auto w-full max-w-2xl'
                  }`}
                  style={{
                    backgroundColor: 'var(--surface)',
                    borderColor: 'var(--border)',
                    borderRadius: 'var(--radius-md)',
                    boxShadow: 'var(--shadow)',
                  }}
                >
                  <div
                    className="mb-6 flex items-center justify-between border-b pb-4"
                    style={{ borderColor: 'var(--border)' }}
                  >
                    <div>
                      <p className="text-[13px] font-medium" style={{ color: 'var(--ink-muted)' }}>
                        Step 1 — Intake
                      </p>
                      <h2 className="font-editorial mt-0.5 text-xl font-medium" style={{ color: 'var(--ink)' }}>
                        File Upload
                      </h2>
                    </div>
                    {hasPopulatedResults && (
                      <button
                        type="button"
                        onClick={() => setIntakeCollapsed(true)}
                        aria-label="Collapse file upload"
                        className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium"
                        style={{ borderColor: 'var(--border)', color: 'var(--ink-muted)' }}
                      >
                        Collapse ▴
                      </button>
                    )}
                  </div>

                  {/* Segmented Control */}
                  <div
                    role="tablist"
                    aria-label="Audio source mode"
                    className="mb-6 grid grid-cols-2 gap-1 rounded-[var(--radius-sm)] p-1"
                    style={{ backgroundColor: 'var(--surface-alt)' }}
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={uploadMode === 'offline'}
                      onClick={() => {
                        setUploadMode('offline');
                        setRunError('');
                      }}
                      className="rounded-[6px] px-3 py-2 text-sm font-medium transition"
                      style={
                        uploadMode === 'offline'
                          ? { backgroundColor: 'var(--surface)', color: 'var(--ink)', boxShadow: '0 1px 3px rgba(28, 25, 23, 0.08)' }
                          : { color: 'var(--ink-muted)' }
                      }
                    >
                      Offline File
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={uploadMode === 'drive'}
                      onClick={() => {
                        setUploadMode('drive');
                        setFileError('');
                      }}
                      className="rounded-[6px] px-3 py-2 text-sm font-medium transition"
                      style={
                        uploadMode === 'drive'
                          ? { backgroundColor: 'var(--surface)', color: 'var(--ink)', boxShadow: '0 1px 3px rgba(28, 25, 23, 0.08)' }
                          : { color: 'var(--ink-muted)' }
                      }
                    >
                      Google Drive / URL
                    </button>
                  </div>

                  <form onSubmit={handleRunAudit} className="space-y-5">
                    {uploadMode === 'offline' ? (
                      <div>
                        <div
                          role="button"
                          tabIndex={isProcessing ? -1 : 0}
                          onClick={() => !isProcessing && fileInputRef.current?.click()}
                          onKeyDown={(e) => {
                            if ((e.key === 'Enter' || e.key === ' ') && !isProcessing) {
                              e.preventDefault();
                              fileInputRef.current?.click();
                            }
                          }}
                          onDragOver={(e) => {
                            e.preventDefault();
                            if (!isProcessing) setDragOver(true);
                          }}
                          onDragLeave={() => setDragOver(false)}
                          onDrop={(e) => {
                            e.preventDefault();
                            setDragOver(false);
                            if (!isProcessing) pickFile(e.dataTransfer.files);
                          }}
                          className={`flex flex-col items-center justify-center rounded-[var(--radius-sm)] border-2 border-dashed px-5 py-9 text-center transition ${
                            isProcessing ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'
                          }`}
                          style={{
                            backgroundColor: 'var(--surface-alt)',
                            borderColor: dragOver ? 'var(--brand)' : 'var(--border)',
                          }}
                        >
                          <div
                            className="mb-3 flex h-11 w-11 items-center justify-center rounded-full"
                            style={{ backgroundColor: 'var(--surface)', color: 'var(--brand)' }}
                          >
                            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2">
                              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                              <polyline points="17 8 12 3 7 8" />
                              <line x1="12" x2="12" y1="3" y2="15" />
                            </svg>
                          </div>
                          <p className="text-sm font-medium" style={{ color: 'var(--ink)' }}>
                            {selectedFile ? selectedFile.name : 'Drop audio file here, or browse'}
                          </p>
                          <p className="font-numeric mt-1.5 text-xs" style={{ color: 'var(--ink-muted)' }}>
                            {selectedFile
                              ? `${formatSize(selectedFile.size)} • Ready to audit`
                              : `.mp3, .wav, .m4a, .ogg, .webm • max ${MAX_FILE_MB} MB`}
                          </p>
                          <input
                            ref={fileInputRef}
                            type="file"
                            accept={ACCEPTED_EXT.join(',')}
                            className="hidden"
                            onChange={(e) => {
                              pickFile(e.target.files);
                              e.target.value = '';
                            }}
                          />
                        </div>

                        {selectedFile && (
                          <div
                            className="mt-3 flex items-center justify-between rounded-[var(--radius-sm)] border px-3.5 py-2 text-xs"
                            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-alt)' }}
                          >
                            <span className="truncate font-medium" style={{ color: 'var(--ink)' }}>
                              {selectedFile.name}
                            </span>
                            <button
                              type="button"
                              disabled={isProcessing}
                              onClick={() => setSelectedFile(null)}
                              className="ml-2 font-medium transition hover:opacity-75"
                              style={{ color: 'var(--fail)' }}
                            >
                              Remove
                            </button>
                          </div>
                        )}

                        {fileError && (
                          <p className="mt-2 text-xs font-medium" style={{ color: 'var(--fail)' }}>
                            {fileError}
                          </p>
                        )}
                      </div>
                    ) : (
                      <div>
                        <label
                          htmlFor="drive-url-input"
                          className="mb-2 block text-[13px] font-medium"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          Google Drive link or audit prompt
                        </label>
                        <textarea
                          id="drive-url-input"
                          rows={4}
                          value={driveInput}
                          disabled={isProcessing}
                          onChange={(e) => setDriveInput(e.target.value)}
                          placeholder="Paste a Google Drive audio link or type a historical audit query..."
                          className="w-full rounded-[var(--radius-sm)] border px-3.5 py-2.5 text-sm outline-none transition"
                          style={{
                            backgroundColor: 'var(--surface)',
                            borderColor: 'var(--border)',
                            color: 'var(--ink)',
                          }}
                        />
                      </div>
                    )}

                    <div
                      className="rounded-[var(--radius-sm)] border px-3.5 py-2.5 text-[13px] leading-relaxed"
                      style={{
                        borderColor: 'var(--border)',
                        backgroundColor: 'var(--surface-alt)',
                        color: 'var(--ink-muted)',
                      }}
                    >
                      <span className="font-semibold" style={{ color: 'var(--ink)' }}>
                        Zero-retention:
                      </span>{' '}
                      Audio is processed in an isolated temporary workspace and deleted immediately after scoring.
                    </div>

                    {runError && (
                      <div
                        role="alert"
                        className="rounded-[var(--radius-sm)] border px-3.5 py-2.5 text-[13px]"
                        style={{
                          backgroundColor: 'var(--fail-tint)',
                          borderColor: 'var(--fail)',
                          color: 'var(--fail)',
                        }}
                      >
                        {runError}
                      </div>
                    )}

                    <button
                      type="submit"
                      disabled={(mcpStatus !== 'online' && mcpStatus !== 'degraded') || isProcessing}
                      className="w-full rounded-[var(--radius-sm)] px-5 py-3 text-sm font-medium text-white transition hover:bg-[var(--brand-hover)] disabled:cursor-not-allowed disabled:opacity-50"
                      style={{ backgroundColor: 'var(--brand)' }}
                    >
                      {isProcessing ? 'Processing Audio & Auditing...' : 'Run Compliance Audit'}
                    </button>
                  </form>
                </section>
              )}

              {/* Results + Flagged Issues Grid */}
              {hasPopulatedResults && (
                <div className="grid items-start gap-6 lg:grid-cols-12">
                  {/* PANEL 2: Verdict Hero + Audio Player + Transcript + Checklist Results */}
                  <section
                    aria-label="Audit Results"
                    className="animate-fadeIn space-y-6 border p-6 sm:p-8 lg:col-span-8"
                    style={{
                      backgroundColor: 'var(--surface)',
                      borderColor: 'var(--border)',
                      borderRadius: 'var(--radius-md)',
                      boxShadow: 'var(--shadow)',
                    }}
                  >
                    {auditResult ? (
                      <>
                        {/* 1. Verdict Hero */}
                        <div
                          className="border-b pb-6"
                          style={{ borderColor: 'var(--border)' }}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-6">
                            <div className="flex items-center gap-5">
                              <ScoreRing value={auditResult.compliancePercent} />
                              <div>
                                <div className="flex items-baseline gap-3">
                                  <span
                                    className="font-editorial text-5xl font-semibold leading-none sm:text-6xl"
                                    style={{ color: 'var(--ink)' }}
                                    title="Severity-weighted score: Critical ×3, Major ×2, Minor ×1"
                                  >
                                    {Number.isFinite(auditResult.compliancePercent)
                                      ? `${auditResult.compliancePercent}%`
                                      : '—'}
                                  </span>
                                  <span
                                    className="text-lg font-semibold uppercase tracking-wide"
                                    style={{
                                      color:
                                        auditResult.overallScore === 'PASS'
                                          ? 'var(--pass)'
                                          : auditResult.overallScore === 'FAIL'
                                          ? 'var(--fail)'
                                          : 'var(--warn)',
                                    }}
                                  >
                                    {auditResult.overallScore === 'INSUFFICIENT_EVIDENCE'
                                      ? 'INSUFFICIENT'
                                      : auditResult.overallScore || 'COMPLETED'}
                                  </span>
                                </div>
                                <p className="mt-2 text-sm" style={{ color: 'var(--ink-muted)' }}>
                                  {passCount} passed · {insufficientCount} insufficient · {failCount} failed
                                </p>
                              </div>
                            </div>

                            <div className="text-left text-[13px] sm:text-right" style={{ color: 'var(--ink-muted)' }}>
                              <p className="font-medium" style={{ color: 'var(--ink)' }}>
                                {auditResult.recruiterName}
                              </p>
                              <p>{auditResult.sourceLabel}</p>
                              <p className="font-numeric text-xs">
                                {auditResult.auditDate
                                  ? new Date(auditResult.auditDate).toLocaleDateString()
                                  : new Date().toLocaleDateString()}
                              </p>
                            </div>
                          </div>

                          {auditResult.reportSummary && (
                            <p
                              className="mt-5 rounded-[var(--radius-sm)] px-4 py-3 text-sm leading-relaxed"
                              style={{
                                backgroundColor: 'var(--warn-tint)',
                                color: 'var(--ink)',
                              }}
                            >
                              {auditResult.reportSummary}
                            </p>
                          )}
                        </div>

                        {/* 2. Audio Player + Transcript */}
                        <div className="space-y-3">
                          <AudioEvidencePlayer
                            audioUrl={audioObjectUrl}
                            seekRequest={seekRequest}
                            onTimeUpdate={setHighlightedTime}
                          />
                          <TranscriptPanel
                            segments={auditResult.transcriptSegments}
                            highlightedTime={highlightedTime}
                            onSelectTime={handleJumpToEvidence}
                          />
                        </div>

                        {/* Checklist Evaluation */}
                        <div className="space-y-3">
                          <p className="text-[13px] font-medium" style={{ color: 'var(--ink-muted)' }}>
                            Checklist evaluation ({checkpoints.length})
                          </p>
                          <ul className="space-y-2.5">
                            {checkpoints.map((cp, idx) => {
                              const open = expandedIdx === idx;
                              const hasTime = Number.isFinite(cp.start_time);
                              return (
                                <li
                                  key={`${cp.checkpoint}-${idx}`}
                                  className="rounded-[var(--radius-sm)] border"
                                  style={{
                                    borderColor: 'var(--border)',
                                    backgroundColor: 'var(--surface-alt)',
                                  }}
                                >
                                  <button
                                    type="button"
                                    onClick={() => setExpandedIdx(open ? -1 : idx)}
                                    aria-expanded={open}
                                    className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
                                  >
                                    <span className="text-sm font-medium" style={{ color: 'var(--ink)' }}>
                                      {cp.checkpoint}
                                    </span>
                                    <div className="flex shrink-0 items-center gap-2">
                                      <SeverityPill severity={cp.severity || 'Major'} />
                                      <StatusBadge status={cp.status} />
                                    </div>
                                  </button>
                                  {open && (
                                    <div
                                      className="space-y-2 border-t px-4 py-3 text-sm leading-relaxed"
                                      style={{
                                        borderColor: 'var(--border)',
                                        backgroundColor: 'var(--surface)',
                                        color: 'var(--ink-muted)',
                                      }}
                                    >
                                      <p>{cp.reasoning}</p>
                                      {hasTime ? (
                                        <button
                                          type="button"
                                          onClick={() => handleJumpToEvidence(cp.start_time)}
                                          className="inline-flex items-center gap-2 rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition hover:bg-[var(--surface-alt)]"
                                          style={{ borderColor: 'var(--border)', color: 'var(--brand)' }}
                                        >
                                          <span className="font-numeric">{formatTimestamp(cp.start_time)}</span>
                                          <span>{cp.quote ? `“${cp.quote}”` : 'Jump to moment'}</span>
                                        </button>
                                      ) : (cp.status === 'FAIL' || cp.status === 'INSUFFICIENT_EVIDENCE') ? (
                                        <p className="text-xs italic" style={{ color: 'var(--ink-muted)' }}>
                                          No matching moment found
                                        </p>
                                      ) : null}
                                    </div>
                                  )}
                                </li>
                              );
                            })}
                          </ul>
                        </div>
                      </>
                    ) : (
                      <div className="prose prose-sm max-w-none text-sm leading-relaxed" style={{ color: 'var(--ink)' }}>
                        <ReactMarkdown>{markdownFallback}</ReactMarkdown>
                      </div>
                    )}
                  </section>

                  {/* PANEL 3: Flagged Issues */}
                  <section
                    aria-label="Flagged Issues"
                    className="animate-fadeIn border p-6 sm:p-8 lg:col-span-4"
                    style={{
                      backgroundColor: 'var(--surface)',
                      borderColor: 'var(--border)',
                      borderRadius: 'var(--radius-md)',
                      boxShadow: 'var(--shadow)',
                    }}
                  >
                    <div
                      className="mb-5 flex items-center justify-between border-b pb-4"
                      style={{ borderColor: 'var(--border)' }}
                    >
                      <div>
                        <p className="text-[13px] font-medium" style={{ color: 'var(--accent)' }}>
                          Action items
                        </p>
                        <h2 className="font-editorial mt-0.5 text-xl font-medium" style={{ color: 'var(--ink)' }}>
                          Flagged Issues
                        </h2>
                      </div>
                      <span
                        className="font-numeric rounded-full border px-2.5 py-0.5 text-xs font-medium"
                        style={{
                          borderColor: 'var(--border)',
                          backgroundColor: 'var(--surface-alt)',
                          color: 'var(--ink-muted)',
                        }}
                      >
                        {flaggedIssues.length}
                      </span>
                    </div>

                    {!auditResult ? (
                      <p className="text-sm" style={{ color: 'var(--ink-muted)' }}>
                        Flagged compliance items appear here when a call audit completes.
                      </p>
                    ) : flaggedIssues.length === 0 ? (
                      <div
                        className="rounded-[var(--radius-sm)] border p-4 text-sm"
                        style={{
                          backgroundColor: 'var(--pass-tint)',
                          borderColor: 'var(--pass)',
                          color: 'var(--pass)',
                        }}
                      >
                        All evaluated checkpoints passed with 0 flagged compliance issues.
                      </div>
                    ) : (
                      <ul className="space-y-3">
                        {flaggedIssues.map((issue, idx) => {
                          const hasTime = Number.isFinite(issue.start_time);
                          return (
                            <li
                              key={`${issue.checkpoint}-${idx}`}
                              className="rounded-[var(--radius-sm)] border p-4"
                              style={{
                                borderColor: 'var(--border)',
                                backgroundColor: 'var(--surface-alt)',
                              }}
                            >
                              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                                <span className="text-sm font-medium" style={{ color: 'var(--ink)' }}>
                                  {issue.checkpoint}
                                </span>
                                <div className="flex items-center gap-1.5">
                                  <SeverityPill severity={issue.severity || 'Major'} />
                                  <StatusBadge status={issue.status} />
                                </div>
                              </div>
                              <p className="text-sm leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
                                {issue.reasoning}
                              </p>
                              <div className="mt-2.5">
                                {hasTime ? (
                                  <button
                                    type="button"
                                    onClick={() => handleJumpToEvidence(issue.start_time)}
                                    className="inline-flex items-center gap-2 rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition hover:bg-[var(--surface)]"
                                    style={{ borderColor: 'var(--border)', color: 'var(--brand)' }}
                                  >
                                    <span className="font-numeric">{formatTimestamp(issue.start_time)}</span>
                                    <span>{issue.quote ? `“${issue.quote}”` : 'Play evidence'}</span>
                                  </button>
                                ) : (
                                  <span className="text-xs italic" style={{ color: 'var(--ink-muted)' }}>
                                    No matching moment found
                                  </span>
                                )}
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </section>
                </div>
              )}
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

function App() {
  const [inStudio, setInStudio] = useState(() => !WAITLIST_ONLY && isStudioPath());
  const [initialAudit, setInitialAudit] = useState(null);

  useEffect(() => {
    if (WAITLIST_ONLY) return undefined;
    const onPopState = () => setInStudio(isStudioPath());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  if (WAITLIST_ONLY) {
    return <LandingPage />;
  }

  const navigateTo = (path) => {
    if (window.location.pathname !== path) {
      window.history.pushState({}, '', path);
    }
    setInStudio(path === '/studio' || path.startsWith('/studio/'));
  };

  if (!inStudio) {
    return (
      <LandingPage
        onOpenStudio={() => navigateTo('/studio')}
        onOpenReport={(audit, sourceLabel) => {
          setInitialAudit({ ...audit, sourceLabel });
          navigateTo('/studio');
        }}
      />
    );
  }

  return (
    <StudioApp
      initialAudit={initialAudit}
      onOpenLanding={() => navigateTo('/')}
    />
  );
}

export default App;

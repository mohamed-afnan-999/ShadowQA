import React, { useCallback, useRef, useState } from 'react';
import axios from 'axios';
import {
  API_BASE,
  FOUNDER_EMAIL,
  PRICING_CONFIG,
  SHOW_STUDIO_NAV_LINK,
} from '../config/landingConfig';

const ACCEPTED_EXT = ['.mp3', '.wav', '.m4a'];
const MAX_FILE_MB = 25;
const TEAM_SIZES = ['1-10', '10-50', '50-200', '200+'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const scrollToId = (id) => {
  const el = typeof document !== 'undefined' ? document.getElementById(id) : null;
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
};

const hasValidExt = (name) => ACCEPTED_EXT.some((ext) => String(name || '').toLowerCase().endsWith(ext));
const formatSize = (b) =>
  b > 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`;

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

const FEATURES = [
  {
    title: 'Works on one-sided audio',
    body: 'Reconstructs the unheard caller’s responses from agent cues, pauses and confirmations, with no PBX or dialler upgrade.',
  },
  {
    title: 'Tuned for real-world accents',
    body: 'Audio conditioning and domain vocabulary handle regional English and fast speech over compressed VoIP lines.',
  },
  {
    title: 'Your checklist, your rules',
    body: 'Edit compliance rules on the fly; every call is scored against the version you set.',
  },
  {
    title: 'Audio is deleted after scoring',
    body: 'Processed in an isolated temporary workspace and deleted immediately after scoring.',
  },
];

// NOTE: Confirm zero-training / zero-retention terms with every AI/STT provider in the pipeline before launch.
const TRUST_LINES = [
  'Inferred lines are always labelled as inferred.',
  'When the evidence isn’t clear, we mark it Insufficient instead of guessing.',
  'Every result quotes the moment in the call it’s based on.',
  'Audio is deleted right after scoring, and isn’t used to train models.',
];

const LEGAL_DRAFTS = {
  Privacy: 'Draft — pending legal review. ShadowQA collects only the work email, company name, and team size you submit for early access. Uploaded sample audio is processed in an isolated temporary directory and deleted immediately after scoring.',
  Security: 'Draft — pending legal review. Audio files are processed in ephemeral per-run directories and removed in a finally block on both success and error. Confirm provider data-processing agreements before production launch.',
  Terms: 'Draft — pending legal review. Early-access accounts include 50 free call audits. Usage beyond monthly plan limits is subject to overage billing once commercial plans are active.',
};

export default function LandingPage({ onOpenStudio, onOpenReport }) {
  const [form, setForm] = useState({ email: '', company: '', teamSize: '', website: '' });
  const [errors, setErrors] = useState({});
  const [file, setFile] = useState(null);
  const [fileError, setFileError] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [phase, setPhase] = useState('idle'); // 'idle' | 'loading' | 'done' | 'error'
  const [apiError, setApiError] = useState('');
  const [demoResult, setDemoResult] = useState(null);
  const [legalDoc, setLegalDoc] = useState(null);
  const fileInputRef = useRef(null);

  const pickFile = useCallback((fileList) => {
    setFileError('');
    const f = fileList?.[0];
    if (!f) return;
    if (!hasValidExt(f.name)) {
      setFileError(`Unsupported format "${f.name}". Use .mp3, .wav, or .m4a.`);
      return;
    }
    if (f.size > MAX_FILE_MB * 1024 * 1024) {
      setFileError(`"${f.name}" exceeds the ${MAX_FILE_MB} MB limit.`);
      return;
    }
    setFile(f);
  }, []);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (phase === 'loading') return;

    const nextErrors = {};
    if (!EMAIL_RE.test(form.email.trim())) nextErrors.email = 'Enter a valid work email.';
    if (!form.company.trim()) nextErrors.company = 'Company or agency name is required.';
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setPhase('loading');
    setApiError('');
    setDemoResult(null);

    try {
      await axios.post(
        `${API_BASE}/api/demo-lead`,
        {
          email: form.email.trim(),
          company: form.company.trim(),
          teamSize: form.teamSize,
          website: form.website,
        },
        { timeout: 10000 }
      );

      if (!file) {
        setDemoResult({ noFile: true });
        setPhase('done');
        return;
      }

      const url = `${API_BASE}/api/audit-upload?filename=${encodeURIComponent(file.name)}`;
      const auditRes = await axios.post(url, file, {
        headers: { 'Content-Type': file.type || 'application/octet-stream' },
        timeout: 180000,
      });

      if (!auditRes?.data?.structuredAudit) {
        throw new Error('Audit completed, but no scorecard was returned.');
      }

      setDemoResult({
        noFile: false,
        sourceLabel: auditRes.data.sourceLabel || file.name,
        audit: auditRes.data.structuredAudit,
      });
      setPhase('done');
    } catch (err) {
      const msg =
        err?.response?.status === 429
          ? 'Too many requests. Please wait a few minutes and try again.'
          : err?.response?.data?.error || err.message || 'Something went wrong. Please try again.';
      setApiError(msg);
      setPhase('error');
    }
  };

  return (
    <div style={{ backgroundColor: 'var(--bg)', color: 'var(--ink)' }} className="min-h-screen antialiased">
      {/* 1. Nav */}
      <header className="sticky top-0 z-40 border-b" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}>
        <div className="mx-auto flex h-16 max-w-[1120px] items-center justify-between px-4 sm:px-6">
          <a href="#top" className="flex items-center gap-2.5 focus:outline-none focus:ring-2 focus:ring-[var(--brand)] rounded">
            <ShadowQALogo />
            <span className="font-editorial text-xl font-semibold" style={{ color: 'var(--ink)' }}>
              Shadow<span style={{ color: 'var(--brand)' }}>QA</span>
            </span>
          </a>

          <nav aria-label="Primary" className="hidden items-center gap-7 text-sm font-medium md:flex" style={{ color: 'var(--ink-muted)' }}>
            <a href="#features" onClick={(e) => { e.preventDefault(); scrollToId('features'); }} className="hover:underline">Features</a>
            <a href="#accuracy" onClick={(e) => { e.preventDefault(); scrollToId('accuracy'); }} className="hover:underline">Accuracy</a>
            <a href="#pricing" onClick={(e) => { e.preventDefault(); scrollToId('pricing'); }} className="hover:underline">Pricing</a>
          </nav>

          <div className="flex items-center gap-3">
            {SHOW_STUDIO_NAV_LINK && onOpenStudio && (
              <button
                type="button"
                onClick={onOpenStudio}
                className="rounded-[var(--radius-sm)] border px-3.5 py-2 text-sm font-medium"
                style={{ borderColor: 'var(--border)', color: 'var(--ink)' }}
              >
                Open Studio
              </button>
            )}
            <button
              type="button"
              onClick={() => scrollToId('demo-form')}
              className="rounded-[var(--radius-sm)] px-4 py-2 text-sm font-medium text-white transition hover:bg-[var(--brand-hover)]"
              style={{ backgroundColor: 'var(--brand)' }}
            >
              Start free audit
            </button>
          </div>
        </div>
      </header>

      <main id="top">
        {/* 2. Hero */}
        <section className="mx-auto max-w-[1120px] px-4 py-16 sm:px-6 sm:py-24">
          <div className="grid items-center gap-12 lg:grid-cols-12">
            <div className="lg:col-span-6">
              <span
                className="inline-block rounded-full border px-3.5 py-1 text-[13px] font-medium"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface)', color: 'var(--ink-muted)' }}
              >
                Built for recruitment and BPO teams
              </span>
              <h1 className="font-editorial mt-5 text-4xl font-semibold leading-[1.08] sm:text-5xl">
                Audit every call, even when you only{' '}
                <em className="italic" style={{ color: 'var(--brand)' }}>record one side.</em>
              </h1>
              <p className="mt-5 text-base leading-relaxed sm:text-lg" style={{ color: 'var(--ink-muted)' }}>
                ShadowQA reconstructs the unheard caller&apos;s side from agent-only recordings and scores every call against your own compliance checklist, in seconds.
              </p>
              <div className="mt-8 flex flex-wrap items-start gap-5">
                <div>
                  <button
                    type="button"
                    onClick={() => scrollToId('demo-form')}
                    className="rounded-[var(--radius-sm)] px-6 py-3 text-sm font-medium text-white transition hover:bg-[var(--brand-hover)]"
                    style={{ backgroundColor: 'var(--brand)' }}
                  >
                    Start free audit
                  </button>
                  <p className="mt-2 text-xs" style={{ color: 'var(--ink-muted)' }}>
                    First 50 calls free. No card needed.
                  </p>
                </div>
                <a
                  href="#pricing"
                  onClick={(e) => { e.preventDefault(); scrollToId('pricing'); }}
                  className="py-3 text-sm font-medium underline underline-offset-4"
                  style={{ color: 'var(--brand)' }}
                >
                  See pricing
                </a>
              </div>
            </div>

            {/* Static Hero Visual: One-sided Transcript + Mini Scorecard */}
            <div
              className="border p-6 lg:col-span-6"
              style={{
                backgroundColor: 'var(--surface)',
                borderColor: 'var(--border)',
                borderRadius: 'var(--radius-md)',
                boxShadow: 'var(--shadow)',
              }}
            >
              <div className="space-y-3 text-sm">
                <div className="flex items-start gap-3">
                  <span className="font-numeric shrink-0 rounded px-1.5 py-0.5 text-xs" style={{ backgroundColor: 'var(--surface-alt)', color: 'var(--ink-muted)' }}>00:04</span>
                  <p><strong style={{ color: 'var(--ink)' }}>Agent</strong> &ldquo;Hi, this is Priya from Acme Staffing about the support role.&rdquo;</p>
                </div>
                <div className="border-l-2 border-dashed pl-3" style={{ borderColor: 'var(--border)', color: 'var(--ink-muted)' }}>
                  <span className="mr-2 text-xs font-medium">Caller (inferred)</span>
                  <span className="italic">&ldquo;Yes, go ahead.&rdquo;</span>
                </div>
                <div className="flex items-start gap-3">
                  <span className="font-numeric shrink-0 rounded px-1.5 py-0.5 text-xs" style={{ backgroundColor: 'var(--surface-alt)', color: 'var(--ink-muted)' }}>00:21</span>
                  <p><strong style={{ color: 'var(--ink)' }}>Agent</strong> &ldquo;Does that location and shift schedule work for you?&rdquo;</p>
                </div>
                <div className="border-l-2 border-dashed pl-3" style={{ borderColor: 'var(--border)', color: 'var(--ink-muted)' }}>
                  <span className="mr-2 text-xs font-medium">Caller (inferred)</span>
                  <span className="italic">&ldquo;Yes, that works.&rdquo;</span>
                </div>
                <div className="flex items-start gap-3">
                  <span className="font-numeric shrink-0 rounded px-1.5 py-0.5 text-xs" style={{ backgroundColor: 'var(--surface-alt)', color: 'var(--ink-muted)' }}>00:58</span>
                  <p><strong style={{ color: 'var(--ink)' }}>Agent</strong> &ldquo;Great, thanks for your time. Goodbye.&rdquo;</p>
                </div>
              </div>

              <div className="mt-5 space-y-2 border-t pt-4" style={{ borderColor: 'var(--border)' }}>
                <div className="flex items-center justify-between rounded-[var(--radius-sm)] px-3 py-2 text-xs" style={{ backgroundColor: 'var(--pass-tint)', color: 'var(--pass)' }}>
                  <span className="font-medium">Company and role disclosure</span>
                  <span className="font-semibold">Pass</span>
                </div>
                <div className="flex items-center justify-between rounded-[var(--radius-sm)] px-3 py-2 text-xs" style={{ backgroundColor: 'var(--fail-tint)', color: 'var(--fail)' }}>
                  <span className="font-medium">Consent disclaimer: no mention before sign-off</span>
                  <span className="font-semibold">Fail</span>
                </div>
              </div>
              <p className="mt-3 text-xs" style={{ color: 'var(--ink-muted)' }}>
                Inferred lines are always labelled.
              </p>
            </div>
          </div>
        </section>

        {/* 3. The problem */}
        <section className="border-y py-16 sm:py-20" style={{ backgroundColor: 'var(--surface-alt)', borderColor: 'var(--border)' }}>
          <div className="mx-auto max-w-[1120px] px-4 sm:px-6">
            <h2 className="font-editorial max-w-2xl text-3xl font-medium sm:text-4xl">
              Most calls are never reviewed.
            </h2>
            <p className="mt-4 max-w-2xl text-base leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
              Manual QA samples only a small slice of calls, leaving teams blind to what happens on the rest. Compliance gaps go unnoticed until they become legal or regulatory problems.
            </p>
          </div>
        </section>

        {/* 4. Features */}
        <section id="features" className="mx-auto max-w-[1120px] scroll-mt-20 px-4 py-16 sm:px-6 sm:py-24">
          <div className="mb-10 max-w-xl">
            <p className="text-[13px] font-medium" style={{ color: 'var(--ink-muted)' }}>Capabilities</p>
            <h2 className="font-editorial mt-1 text-3xl font-medium sm:text-4xl">
              Built for real-world call audio
            </h2>
          </div>
          <div className="grid gap-6 sm:grid-cols-2">
            {FEATURES.map((f) => (
              <article
                key={f.title}
                className="border p-6"
                style={{
                  backgroundColor: 'var(--surface)',
                  borderColor: 'var(--border)',
                  borderRadius: 'var(--radius-md)',
                  boxShadow: 'var(--shadow)',
                }}
              >
                <h3 className="font-editorial text-lg font-medium">{f.title}</h3>
                <p className="mt-2 text-sm leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
                  {f.body}
                </p>
              </article>
            ))}
          </div>
        </section>

        {/* 5. Accuracy and trust lines */}
        <section id="accuracy" className="border-y py-14" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}>
          <div className="mx-auto max-w-[1120px] px-4 sm:px-6">
            <p className="mb-6 text-[13px] font-medium" style={{ color: 'var(--ink-muted)' }}>Accuracy and trust</p>
            <div className="grid gap-4 sm:grid-cols-2">
              {TRUST_LINES.map((line) => (
                <div key={line} className="flex items-start gap-3">
                  <span className="mt-1 inline-block h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: 'var(--brand)' }} />
                  <p className="text-sm leading-relaxed">{line}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* 6. Pricing */}
        <section id="pricing" className="mx-auto max-w-[1120px] scroll-mt-20 px-4 py-16 sm:px-6 sm:py-24">
          <div className="mb-10 max-w-2xl">
            <h2 className="font-editorial text-3xl font-medium sm:text-4xl">Simple, usage-based pricing</h2>
            <p className="mt-2 text-base" style={{ color: 'var(--ink-muted)' }}>
              Your first 50 calls are free. After that, pick the plan that fits your volume.
            </p>
          </div>

          <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-4">
            {PRICING_CONFIG.tiers.map((tier) => (
              <div
                key={tier.id}
                aria-label={`${tier.name} plan`}
                className="flex flex-col justify-between border p-6"
                style={{
                  backgroundColor: 'var(--surface)',
                  borderColor: tier.popular ? 'var(--brand)' : 'var(--border)',
                  borderWidth: tier.popular ? '2px' : '1px',
                  borderRadius: 'var(--radius-md)',
                  boxShadow: 'var(--shadow)',
                }}
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-editorial text-xl font-medium">{tier.name}</h3>
                    {tier.popular && (
                      <span className="rounded-full px-2.5 py-0.5 text-xs font-medium text-white" style={{ backgroundColor: 'var(--brand)' }}>
                        Most popular
                      </span>
                    )}
                  </div>
                  <div className="mt-4">
                    {tier.monthlyPrice === null ? (
                      <p className="text-sm font-medium" style={{ color: 'var(--brand)' }}>
                        Early-access pricing, contact us
                      </p>
                    ) : (
                      tier.monthlyPrice === 'Custom' ?
                      <p className="font-editorial text-3xl font-semibold">{tier.monthlyPrice}</p>:
                      <p className="font-editorial text-2xl font-semibold">£{tier.monthlyPrice}/month</p>
                    )}
                  </div>
                  <p className="mt-3 text-sm font-medium">
                    {tier.minutesPerMonth
                      ? `${tier.minutesPerMonth.toLocaleString()} audible minutes / month`
                      : 'Beyond 100,000 audible minutes / month'}
                    {tier.bonusMinutes > 0 && (
                      <span className="block text-xs" style={{ color: 'var(--brand)' }}>
                        + {tier.bonusMinutes} bonus audible minutes each month
                      </span>
                    )}
                  </p>
                  <p className="mt-2 text-xs leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
                    {tier.description}
                  </p>
                </div>

                <div className="mt-6">
                  {tier.id === 'enterprise' ? (
                    <a
                      href={`mailto:${FOUNDER_EMAIL}?subject=ShadowQA%20Enterprise%20Pricing`}
                      className="block w-full rounded-[var(--radius-sm)] border px-4 py-2.5 text-center text-sm font-medium transition hover:bg-[var(--surface-alt)]"
                      style={{ borderColor: 'var(--border)', color: 'var(--ink)' }}
                    >
                      {tier.ctaLabel}
                    </a>
                  ) : (
                    <button
                      type="button"
                      onClick={() => scrollToId('demo-form')}
                      className="w-full rounded-[var(--radius-sm)] px-4 py-2.5 text-sm font-medium text-white transition hover:bg-[var(--brand-hover)]"
                      style={{ backgroundColor: 'var(--brand)' }}
                    >
                      {tier.ctaLabel}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          <div className="mt-6 space-y-2 text-xs leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
            <p>
              <strong>Audible audio minutes:</strong> minutes of detected speech, with silence excluded. First 50 calls are free for every new customer.
            </p>
            <p>
              <strong>How overages work:</strong> Soft cap: if you use up your monthly minutes you can keep auditing without interruption. We&apos;ll show a warning when you reach your limit, and extra minutes are billed at a slightly higher per-minute rate.
            </p>
          </div>
        </section>

        {/* 7. Final CTA: Signup and live demo */}
        <section id="demo-form" className="border-t py-16 sm:py-24" style={{ backgroundColor: 'var(--surface-alt)', borderColor: 'var(--border)' }}>
          <div className="mx-auto max-w-2xl px-4 sm:px-6">
            <div
              className="border p-6 sm:p-8"
              style={{
                backgroundColor: 'var(--surface)',
                borderColor: 'var(--border)',
                borderRadius: 'var(--radius-md)',
                boxShadow: 'var(--shadow)',
              }}
            >
              <h2 className="font-editorial text-2xl font-medium sm:text-3xl">Start your free 50-call audit</h2>
              <p className="mt-1.5 text-sm" style={{ color: 'var(--ink-muted)' }}>
                Upload a sample call and see your scorecard in under a minute.
              </p>

              <form onSubmit={handleSubmit} noValidate className="mt-6 space-y-4">
                {/* Honeypot */}
                <input
                  type="text"
                  name="website"
                  tabIndex={-1}
                  autoComplete="off"
                  value={form.website}
                  onChange={(e) => setForm({ ...form, website: e.target.value })}
                  className="hidden"
                  aria-hidden="true"
                />

                <div>
                  <label htmlFor="lp-email" className="mb-1 block text-[13px] font-medium">
                    Work email <span style={{ color: 'var(--fail)' }}>*</span>
                  </label>
                  <input
                    id="lp-email"
                    type="email"
                    value={form.email}
                    disabled={phase === 'loading'}
                    onChange={(e) => setForm({ ...form, email: e.target.value })}
                    placeholder="you@company.com"
                    className="w-full rounded-[var(--radius-sm)] border px-3.5 py-2.5 text-sm outline-none"
                    style={{ borderColor: errors.email ? 'var(--fail)' : 'var(--border)', backgroundColor: 'var(--surface)' }}
                  />
                  {errors.email && <p className="mt-1 text-xs" style={{ color: 'var(--fail)' }}>{errors.email}</p>}
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="lp-company" className="mb-1 block text-[13px] font-medium">
                      Company or agency name <span style={{ color: 'var(--fail)' }}>*</span>
                    </label>
                    <input
                      id="lp-company"
                      type="text"
                      value={form.company}
                      disabled={phase === 'loading'}
                      onChange={(e) => setForm({ ...form, company: e.target.value })}
                      placeholder="Acme Staffing"
                      className="w-full rounded-[var(--radius-sm)] border px-3.5 py-2.5 text-sm outline-none"
                      style={{ borderColor: errors.company ? 'var(--fail)' : 'var(--border)', backgroundColor: 'var(--surface)' }}
                    />
                    {errors.company && <p className="mt-1 text-xs" style={{ color: 'var(--fail)' }}>{errors.company}</p>}
                  </div>
                  <div>
                    <label htmlFor="lp-team" className="mb-1 block text-[13px] font-medium">
                      Team size (optional)
                    </label>
                    <select
                      id="lp-team"
                      value={form.teamSize}
                      disabled={phase === 'loading'}
                      onChange={(e) => setForm({ ...form, teamSize: e.target.value })}
                      className="w-full rounded-[var(--radius-sm)] border px-3.5 py-2.5 text-sm outline-none"
                      style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface)' }}
                    >
                      <option value="">Select team size</option>
                      {TEAM_SIZES.map((s) => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <p className="mb-1.5 text-[13px] font-medium">Sample call (optional)</p>
                  <div
                    role="button"
                    tabIndex={phase === 'loading' ? -1 : 0}
                    aria-label="Upload sample audio file (.mp3, .wav, .m4a up to 25 MB)"
                    onClick={() => phase !== 'loading' && fileInputRef.current?.click()}
                    onKeyDown={(e) => {
                      if ((e.key === 'Enter' || e.key === ' ') && phase !== 'loading') {
                        e.preventDefault();
                        fileInputRef.current?.click();
                      }
                    }}
                    onDragOver={(e) => { e.preventDefault(); if (phase !== 'loading') setDragOver(true); }}
                    onDragLeave={() => setDragOver(false)}
                    onDrop={(e) => { e.preventDefault(); setDragOver(false); if (phase !== 'loading') pickFile(e.dataTransfer.files); }}
                    className="cursor-pointer rounded-[var(--radius-sm)] border-2 border-dashed px-4 py-6 text-center transition"
                    style={{
                      backgroundColor: 'var(--surface-alt)',
                      borderColor: dragOver ? 'var(--brand)' : 'var(--border)',
                    }}
                  >
                    <p className="text-sm font-medium">{file ? file.name : 'Drag and drop a call recording, or browse'}</p>
                    <p className="font-numeric mt-1 text-xs" style={{ color: 'var(--ink-muted)' }}>
                      {file ? formatSize(file.size) : '.mp3, .wav, .m4a • up to 25 MB'}
                    </p>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept={ACCEPTED_EXT.join(',')}
                      className="hidden"
                      onChange={(e) => { pickFile(e.target.files); e.target.value = ''; }}
                    />
                  </div>
                  {file && (
                    <div className="mt-2 flex items-center justify-between text-xs">
                      <span className="font-numeric" style={{ color: 'var(--ink-muted)' }}>{file.name} ({formatSize(file.size)})</span>
                      <button type="button" onClick={() => setFile(null)} style={{ color: 'var(--fail)' }}>Remove</button>
                    </div>
                  )}
                  {fileError && <p className="mt-1.5 text-xs" style={{ color: 'var(--fail)' }}>{fileError}</p>}
                </div>

                {apiError && (
                  <div role="alert" className="rounded-[var(--radius-sm)] border px-3.5 py-2.5 text-xs" style={{ backgroundColor: 'var(--fail-tint)', borderColor: 'var(--fail)', color: 'var(--fail)' }}>
                    {apiError}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={phase === 'loading'}
                  className="w-full rounded-[var(--radius-sm)] px-5 py-3 text-sm font-medium text-white transition hover:bg-[var(--brand-hover)] disabled:opacity-60"
                  style={{ backgroundColor: 'var(--brand)' }}
                >
                  {phase === 'loading' ? 'Transcribing, reconstructing, scoring...' : 'Start free audit'}
                </button>
                <p className="text-center text-xs" style={{ color: 'var(--ink-muted)' }}>
                  Audio is deleted right after scoring.
                </p>
              </form>

              {phase === 'done' && demoResult?.noFile && (
                <div className="mt-5 rounded-[var(--radius-sm)] border p-4 text-sm" style={{ backgroundColor: 'var(--pass-tint)', borderColor: 'var(--pass)', color: 'var(--pass)' }}>
                  You&apos;re in. We&apos;ll email you to get started.
                </div>
              )}

              {phase === 'done' && demoResult?.audit && (
                <div className="mt-6 space-y-4 border-t pt-6" style={{ borderColor: 'var(--border)' }}>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="font-editorial text-xl font-medium">
                        Score: <span className="font-numeric">{demoResult.audit.compliancePercent ?? '—'}%</span>
                      </p>
                      <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                        {demoResult.audit.complianceReport?.filter((c) => c.status === 'PASS').length || 0} passed ·{' '}
                        {demoResult.audit.complianceReport?.filter((c) => c.status === 'FAIL').length || 0} failed
                      </p>
                    </div>
                    {onOpenReport && (
                      <button
                        type="button"
                        onClick={() => onOpenReport(demoResult.audit, demoResult.sourceLabel)}
                        className="rounded-[var(--radius-sm)] border px-3.5 py-1.5 text-xs font-medium"
                        style={{ borderColor: 'var(--border)', color: 'var(--brand)' }}
                      >
                        Open full report
                      </button>
                    )}
                  </div>
                  <ul className="space-y-2">
                    {(demoResult.audit.complianceReport || []).map((cp, idx) => (
                      <li key={idx} className="rounded-[var(--radius-sm)] border p-3 text-xs" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-alt)' }}>
                        <div className="flex items-center justify-between gap-2 font-medium">
                          <span>{cp.checkpoint}</span>
                          <span style={{ color: cp.status === 'PASS' ? 'var(--pass)' : cp.status === 'FAIL' ? 'var(--fail)' : 'var(--warn)' }}>
                            {cp.status === 'PASS' ? 'Pass' : cp.status === 'FAIL' ? 'Fail' : 'Insufficient'}
                          </span>
                        </div>
                        {cp.quote && <p className="mt-1 italic" style={{ color: 'var(--ink-muted)' }}>&ldquo;{cp.quote}&rdquo;</p>}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </div>
        </section>
      </main>

      {/* 8. Footer */}
      <footer className="border-t py-10" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}>
        <div className="mx-auto flex max-w-[1120px] flex-col justify-between gap-6 px-4 text-sm sm:flex-row sm:items-center sm:px-6">
          <div>
            <div className="flex items-center gap-2">
              <ShadowQALogo className="h-6 w-6" />
              <span className="font-editorial font-semibold">ShadowQA</span>
            </div>
            <p className="mt-1 text-xs" style={{ color: 'var(--ink-muted)' }}>
              ShadowQA: automated compliance auditing for one-sided call audio. Audio is deleted immediately after scoring.
            </p>
            <p className="mt-1 text-xs" style={{ color: 'var(--ink-muted)' }}>
              © {new Date().getFullYear()} ShadowQA.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs" style={{ color: 'var(--ink-muted)' }}>
            <a href="#features" onClick={(e) => { e.preventDefault(); scrollToId('features'); }} className="hover:underline">Features</a>
            <a href="#pricing" onClick={(e) => { e.preventDefault(); scrollToId('pricing'); }} className="hover:underline">Pricing</a>
            {['Privacy', 'Security', 'Terms'].map((doc) => (
              <button key={doc} type="button" onClick={() => setLegalDoc(doc)} className="hover:underline">
                {doc}
              </button>
            ))}
            <a href={`mailto:${FOUNDER_EMAIL}?subject=ShadowQA%20Inquiry`} className="font-medium underline" style={{ color: 'var(--brand)' }}>
              Talk to the founder
            </a>
          </div>
        </div>
      </footer>

      {legalDoc && (
        <div role="dialog" aria-modal="true" aria-label={`${legalDoc} draft`} className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="max-w-md border p-6" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', borderRadius: 'var(--radius-md)' }}>
            <h3 className="font-editorial text-xl font-medium">{legalDoc} (Draft)</h3>
            <p className="mt-3 text-sm leading-relaxed" style={{ color: 'var(--ink-muted)' }}>{LEGAL_DRAFTS[legalDoc]}</p>
            <button
              type="button"
              onClick={() => setLegalDoc(null)}
              className="mt-5 rounded-[var(--radius-sm)] px-4 py-2 text-sm font-medium text-white"
              style={{ backgroundColor: 'var(--brand)' }}
            >
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

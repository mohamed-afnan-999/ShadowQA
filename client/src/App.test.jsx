import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import axios from 'axios';
import App from './App';
import QAChecklistAdmin from './QAChecklistAdmin';

jest.mock('react-markdown', () => ({ children }) => <>{children}</>, { virtual: true });

jest.mock('axios', () => ({
  __esModule: true,
  default: {
    get: jest.fn(),
    post: jest.fn(),
    put: jest.fn(),
    delete: jest.fn(),
    isCancel: jest.fn(() => false),
  },
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

class MockEventSource {
  static instances = [];
  constructor(url) {
    this.url = url;
    this.onmessage = null;
    this.onerror = null;
    this.close = jest.fn();
    MockEventSource.instances.push(this);
  }
}

function setInputValue(el, value) {
  const proto = el.tagName === 'TEXTAREA'
    ? window.HTMLTextAreaElement.prototype
    : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('ShadowQA Studio Console & QAChecklistAdmin', () => {
  let container;
  let root;

  beforeAll(() => {
    global.EventSource = MockEventSource;
    window.EventSource = MockEventSource;
    Element.prototype.scrollIntoView = jest.fn();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    window.history.pushState({}, '', '/studio');
    MockEventSource.instances = [];
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('scopes EventSource with runId, streams SSE telemetry, and runs Google Drive / URL orchestration', async () => {
    axios.get.mockImplementation((url) => {
      if (url === 'http://localhost:3001/') {
        return Promise.resolve({ data: { status: 'online' } });
      }
      return Promise.resolve({ data: [] });
    });
    axios.post.mockResolvedValue({
      data: {
        summary: 'Audit finished cleanly.',
        structuredAudit: {
          auditStatus: 'COMPLETED',
          recruiterName: 'Priya S.',
          overallScore: 'FAIL',
          compliancePercent: 50,
          reportSummary: 'Missing consent disclaimer.',
          complianceReport: [
            { checkpoint: 'Company Disclosure', status: 'PASS', reasoning: 'Stated at 00:04.' },
            { checkpoint: 'Consent Disclaimer', status: 'FAIL', reasoning: 'Not mentioned before sign-off.' },
          ],
          flaggedIssues: [
            { checkpoint: 'Consent Disclaimer', status: 'FAIL', reasoning: 'Not mentioned before sign-off.' },
          ],
        },
      },
    });

    await act(async () => {
      root.render(<App />);
    });
    await flushMicrotasks();

    expect(MockEventSource.instances.length).toBe(1);
    const sse = MockEventSource.instances[0];
    const parsedSseUrl = new URL(sse.url);
    expect(parsedSseUrl.pathname).toBe('/api/status');
    const runId = parsedSseUrl.searchParams.get('runId');
    expect(runId).toBeTruthy();

    // Panels 2 & 3 are hidden before processing
    expect(container.querySelector('[aria-label="Audit Results"]')).toBeNull();
    expect(container.querySelector('[aria-label="Flagged Issues"]')).toBeNull();

    await act(async () => {
      sse.onmessage?.({ data: 'Downloading audio file...' });
      sse.onerror?.(new Event('error'));
    });
    // Clutter elements should not be rendered in the UI
    expect(container.querySelector('.status-indicator')).toBeNull();
    expect(container.textContent).not.toContain('Pipeline Telemetry');
    expect(container.textContent).not.toContain('16kHz MONO');
    expect(container.textContent).not.toContain('Profile Placeholder');

    // Switch to Google Drive / URL tab
    const tabs = container.querySelectorAll('[role="tab"]');
    await act(async () => {
      tabs[1].click();
    });

    const driveTextarea = container.querySelector('#drive-url-input');
    const submitBtn = container.querySelector('section[aria-label="Audio intake"] button[type="submit"]');

    await act(async () => {
      setInputValue(driveTextarea, 'https://drive.google.com/file/d/abc/view');
    });
    await act(async () => {
      submitBtn.click();
    });
    await flushMicrotasks();

    expect(axios.post).toHaveBeenCalledWith(
      'http://localhost:3001/api/orchestrate',
      expect.objectContaining({ prompt: 'https://drive.google.com/file/d/abc/view', runId }),
      expect.objectContaining({ timeout: 120000 })
    );

    // Panels 2 & 3 pop in after completion
    const resultsPanel = container.querySelector('[aria-label="Audit Results"]');
    const issuesPanel = container.querySelector('[aria-label="Flagged Issues"]');
    expect(resultsPanel).not.toBeNull();
    expect(issuesPanel).not.toBeNull();
    expect(resultsPanel.textContent).toContain('Priya S.');
    expect(issuesPanel.textContent).toContain('Consent Disclaimer');

    await act(async () => {
      root.unmount();
    });
    expect(sse.close).toHaveBeenCalled();
  });

  it('uploads an offline audio file to POST /api/audit-upload and pops in results', async () => {
    axios.get.mockImplementation((url) => {
      if (url === 'http://localhost:3001/') {
        return Promise.resolve({ data: { status: 'online' } });
      }
      return Promise.resolve({ data: [] });
    });
    axios.post.mockResolvedValue({
      data: {
        status: 'Success',
        sourceLabel: 'sample.wav',
        structuredAudit: {
          auditStatus: 'COMPLETED',
          recruiterName: 'Alex R.',
          overallScore: 'PASS',
          compliancePercent: 100,
          reportSummary: 'All rules satisfied.',
          complianceReport: [
            { checkpoint: 'Greeting', status: 'PASS', reasoning: 'Clear greeting.' },
          ],
          flaggedIssues: [],
        },
      },
    });

    await act(async () => {
      root.render(<App />);
    });
    await flushMicrotasks();

    const fileInput = container.querySelector('input[type="file"]');
    const mockFile = new File(['dummy-audio-bytes'], 'sample.wav', { type: 'audio/wav' });
    Object.defineProperty(fileInput, 'files', { value: [mockFile], configurable: true });

    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flushMicrotasks();

    expect(container.textContent).toContain('sample.wav');

    const submitBtn = container.querySelector('section[aria-label="Audio intake"] button[type="submit"]');
    await act(async () => {
      submitBtn.click();
    });
    await flushMicrotasks();

    expect(axios.post).toHaveBeenCalledWith(
      expect.stringContaining('http://localhost:3001/api/audit-upload?runId='),
      mockFile,
      expect.objectContaining({
        headers: { 'Content-Type': 'audio/wav' },
      })
    );

    expect(container.querySelector('[aria-label="Audit Results"]').textContent).toContain('Alex R.');
    expect(container.querySelector('[aria-label="Flagged Issues"]').textContent).toContain('0 flagged compliance issues');
  });

  it('keeps Run Compliance Audit enabled when health check returns 503 degraded', async () => {
    axios.get.mockImplementation((url) => {
      if (url === 'http://localhost:3001/') {
        return Promise.reject({
          message: 'Service Unavailable',
          response: { status: 503, data: { status: 'degraded' } },
        });
      }
      return Promise.resolve({ data: [] });
    });

    await act(async () => {
      root.render(<App />);
    });
    await flushMicrotasks();

    const submitBtn = container.querySelector('section[aria-label="Audio intake"] button[type="submit"]');
    expect(submitBtn.disabled).toBe(false);
  });

  it('renders LandingPage at / by default without opening Studio SSE', async () => {
    window.history.pushState({}, '', '/');

    await act(async () => {
      root.render(<App />);
    });
    await flushMicrotasks();

    expect(MockEventSource.instances.length).toBe(0);
    expect(container.textContent).toContain('Audit every call');
    expect(container.textContent).toContain('Start free audit');
  });

  it('navigates between Studio Console and LandingPage', async () => {
    axios.get.mockResolvedValue({ data: { status: 'online' } });

    await act(async () => {
      root.render(<App />);
    });
    await flushMicrotasks();

    const landingBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Landing Page')
    );
    expect(landingBtn).toBeTruthy();

    await act(async () => {
      landingBtn.click();
    });
    await flushMicrotasks();

    expect(window.location.pathname).toBe('/');
    expect(container.textContent).toContain('Audit every call');
    expect(container.textContent).toContain('Start free audit');
  });

  it('displays a visible error banner in QAChecklistAdmin when CRUD requests fail', async () => {
    axios.get.mockRejectedValueOnce({
      message: 'Network Error',
      response: { data: { error: 'Failed to load QA checklist from MongoDB' } },
    });

    await act(async () => {
      root.render(<QAChecklistAdmin />);
    });
    await flushMicrotasks();

    const adminPanel = container.querySelector('.admin-panel');
    expect(adminPanel).not.toBeNull();
    expect(adminPanel.textContent).toContain('Failed to load QA checklist from MongoDB');

    axios.post.mockRejectedValueOnce({
      message: 'Request failed with status code 400',
      response: { data: { error: 'Criteria cannot be empty' } },
    });

    const addInput = adminPanel.querySelector('.add-criteria-form input');
    const addForm = adminPanel.querySelector('.add-criteria-form');
    await act(async () => {
      setInputValue(addInput, 'Check greeting');
    });
    await act(async () => {
      addForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flushMicrotasks();

    expect(adminPanel.textContent).toContain('Criteria cannot be empty');
  });
});

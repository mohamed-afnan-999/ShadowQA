import React, { useState, useEffect, useCallback } from 'react';
import axios from 'axios';

const API_URL = 'http://localhost:3001/api/qa-checklist';
const REQUEST_TIMEOUT_MS = 10000;
const SEVERITY_OPTIONS = ['Critical', 'Major', 'Minor'];

function extractErrorMessage(err, fallback) {
    return err?.response?.data?.error || err?.message || fallback;
}

export function SeverityPill({ severity = 'Major' }) {
    const styles = {
        Critical: { backgroundColor: 'var(--fail-tint)', color: 'var(--fail)' },
        Major: { backgroundColor: 'var(--warn-tint)', color: 'var(--warn)' },
        Minor: { backgroundColor: 'var(--surface-alt)', color: 'var(--ink-muted)' },
    };
    const cfg = styles[severity] || styles.Major;
    return (
        <span
            className="inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium"
            style={cfg}
        >
            {severity}
        </span>
    );
}

export default function QAChecklistAdmin({ isCollapsed = false }) {
    const [checklist, setChecklist] = useState([]);
    const [newCriteria, setNewCriteria] = useState('');
    const [newSeverity, setNewSeverity] = useState('Major');
    const [editingId, setEditingId] = useState(null);
    const [editValue, setEditValue] = useState('');
    const [editSeverity, setEditSeverity] = useState('Major');
    const [openMenuId, setOpenMenuId] = useState(null);
    const [confirmDeleteId, setConfirmDeleteId] = useState(null);
    const [error, setError] = useState(null);

    const fetchChecklist = useCallback(async () => {
        try {
            const response = await axios.get(`${API_URL}?t=${Date.now()}`, {
                timeout: REQUEST_TIMEOUT_MS
            });

            if (Array.isArray(response.data)) {
                setChecklist(response.data);
                setError(null);
            } else {
                setError('Unexpected response format while loading QA checklist.');
            }
        } catch (err) {
            setError(extractErrorMessage(err, 'Failed to fetch checklist.'));
        }
    }, []);

    useEffect(() => {
        fetchChecklist();
    }, [fetchChecklist]);

    const handleAdd = async (e) => {
        e.preventDefault();
        if (!newCriteria.trim()) return;

        try {
            await axios.post(
                API_URL,
                { criteria: newCriteria.trim(), severity: newSeverity },
                { timeout: REQUEST_TIMEOUT_MS }
            );
            setNewCriteria('');
            setNewSeverity('Major');
            setError(null);
            await fetchChecklist();
        } catch (err) {
            setError(extractErrorMessage(err, 'Failed to add criteria.'));
        }
    };

    const handleDuplicate = async (item) => {
        setOpenMenuId(null);
        try {
            await axios.post(
                API_URL,
                {
                    criteria: `${item.criteria} (Copy)`,
                    severity: item.severity || 'Major',
                },
                { timeout: REQUEST_TIMEOUT_MS }
            );
            setError(null);
            await fetchChecklist();
        } catch (err) {
            setError(extractErrorMessage(err, 'Failed to duplicate criteria.'));
        }
    };

    const handleDelete = async (id) => {
        try {
            await axios.delete(`${API_URL}/${id}`, {
                timeout: REQUEST_TIMEOUT_MS
            });
            setConfirmDeleteId(null);
            setOpenMenuId(null);
            setError(null);
            await fetchChecklist();
        } catch (err) {
            setError(extractErrorMessage(err, 'Failed to delete criteria.'));
        }
    };

    const startEdit = (item) => {
        setOpenMenuId(null);
        setConfirmDeleteId(null);
        setEditingId(item._id);
        setEditValue(item.criteria);
        setEditSeverity(item.severity || 'Major');
    };

    const handleUpdate = async (id) => {
        if (!editValue.trim()) return;
        try {
            await axios.put(
                `${API_URL}/${id}`,
                { criteria: editValue.trim(), severity: editSeverity },
                { timeout: REQUEST_TIMEOUT_MS }
            );
            setEditingId(null);
            setError(null);
            await fetchChecklist();
        } catch (err) {
            setError(extractErrorMessage(err, 'Failed to update criteria.'));
        }
    };

    if (isCollapsed) {
        return null;
    }

    return (
        <div
            className="admin-panel flex h-full flex-col p-6"
            style={{ backgroundColor: 'var(--surface)', color: 'var(--ink)' }}
        >
            <div
                className="mb-4 flex items-center justify-between border-b pb-4"
                style={{ borderColor: 'var(--border)' }}
            >
                <div>
                    <p className="text-[13px] font-medium" style={{ color: 'var(--ink-muted)' }}>
                        Compliance rules
                    </p>
                    <h3 className="font-editorial text-lg font-medium" style={{ color: 'var(--ink)' }}>
                        QA Checklist Manager
                    </h3>
                </div>
                <span
                    className="font-numeric rounded-full border px-2.5 py-0.5 text-xs font-medium"
                    style={{
                        borderColor: 'var(--border)',
                        backgroundColor: 'var(--surface-alt)',
                        color: 'var(--ink-muted)',
                    }}
                >
                    {checklist.length}
                </span>
            </div>

            {error && (
                <div
                    role="alert"
                    className="admin-error-banner mb-4 flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border px-3.5 py-2.5 text-[13px]"
                    style={{
                        backgroundColor: 'var(--fail-tint)',
                        borderColor: 'var(--fail)',
                        color: 'var(--fail)',
                    }}
                >
                    <span>{error}</span>
                    <button
                        type="button"
                        onClick={() => setError(null)}
                        aria-label="Dismiss error"
                        className="shrink-0 rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition hover:opacity-80"
                        style={{ borderColor: 'var(--fail)', color: 'var(--fail)' }}
                    >
                        Dismiss
                    </button>
                </div>
            )}

            <form onSubmit={handleAdd} className="add-criteria-form mb-5 space-y-2">
                <input
                    type="text"
                    placeholder="Add new compliance rule..."
                    value={newCriteria}
                    onChange={(e) => setNewCriteria(e.target.value)}
                    className="w-full rounded-[var(--radius-sm)] border px-3 py-2 text-sm outline-none transition"
                    style={{
                        backgroundColor: 'var(--surface)',
                        borderColor: 'var(--border)',
                        color: 'var(--ink)',
                    }}
                />
                <div className="flex items-center gap-2">
                    <select
                        aria-label="New rule severity"
                        value={newSeverity}
                        onChange={(e) => setNewSeverity(e.target.value)}
                        className="flex-1 rounded-[var(--radius-sm)] border px-3 py-2 text-sm outline-none"
                        style={{
                            backgroundColor: 'var(--surface)',
                            borderColor: 'var(--border)',
                            color: 'var(--ink)',
                        }}
                    >
                        {SEVERITY_OPTIONS.map((sev) => (
                            <option key={sev} value={sev}>
                                {sev}
                            </option>
                        ))}
                    </select>
                    <button
                        type="submit"
                        className="shrink-0 rounded-[var(--radius-sm)] px-4 py-2 text-sm font-medium text-white transition hover:bg-[var(--brand-hover)]"
                        style={{ backgroundColor: 'var(--brand)' }}
                    >
                        Add Rule
                    </button>
                </div>
            </form>

            <div className="flex-1 overflow-y-auto">
                {checklist.length === 0 ? (
                    <div
                        className="rounded-[var(--radius-sm)] border border-dashed px-4 py-6 text-center text-[13px]"
                        style={{
                            borderColor: 'var(--border)',
                            backgroundColor: 'var(--surface-alt)',
                            color: 'var(--ink-muted)',
                        }}
                    >
                        No QA criteria found in the database. Add one above.
                    </div>
                ) : (
                    <table className="w-full border-collapse text-left text-sm">
                        <thead>
                            <tr
                                className="border-b text-[12px] font-medium"
                                style={{ borderColor: 'var(--border)', color: 'var(--ink-muted)' }}
                            >
                                <th className="py-2 pr-2">#</th>
                                <th className="py-2 pr-2">Rule</th>
                                <th className="py-2 pr-2">Severity</th>
                                <th className="py-2 text-right">Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {checklist.map((item, idx) => {
                                const isEditing = editingId === item._id;
                                const isConfirmingDelete = confirmDeleteId === item._id;
                                const isMenuOpen = openMenuId === item._id;
                                const severity = item.severity || 'Major';

                                return (
                                    <tr
                                        key={item._id}
                                        className="group border-b align-top transition hover:bg-[var(--surface-alt)]"
                                        style={{ borderColor: 'var(--border)' }}
                                    >
                                        <td
                                            className="font-numeric py-3 pr-2 text-xs font-medium"
                                            style={{ color: 'var(--ink-muted)' }}
                                        >
                                            {String(idx + 1).padStart(2, '0')}
                                        </td>

                                        <td className="w-full py-3 pr-2" colSpan={isEditing ? 3 : 1}>
                                            {isEditing ? (
                                                <div className="space-y-2">
                                                    <input
                                                        type="text"
                                                        value={editValue}
                                                        onChange={(e) => setEditValue(e.target.value)}
                                                        className="w-full rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-sm outline-none"
                                                        style={{
                                                            backgroundColor: 'var(--surface)',
                                                            borderColor: 'var(--border)',
                                                            color: 'var(--ink)',
                                                        }}
                                                    />
                                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                                        <select
                                                            aria-label="Edit rule severity"
                                                            value={editSeverity}
                                                            onChange={(e) => setEditSeverity(e.target.value)}
                                                            className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs outline-none"
                                                            style={{
                                                                backgroundColor: 'var(--surface)',
                                                                borderColor: 'var(--border)',
                                                                color: 'var(--ink)',
                                                            }}
                                                        >
                                                            {SEVERITY_OPTIONS.map((sev) => (
                                                                <option key={sev} value={sev}>
                                                                    {sev}
                                                                </option>
                                                            ))}
                                                        </select>
                                                        <div className="flex gap-1.5">
                                                            <button
                                                                type="button"
                                                                onClick={() => handleUpdate(item._id)}
                                                                className="rounded-[var(--radius-sm)] px-3 py-1 text-xs font-medium text-white"
                                                                style={{ backgroundColor: 'var(--brand)' }}
                                                            >
                                                                Save
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => setEditingId(null)}
                                                                className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium"
                                                                style={{ borderColor: 'var(--border)', color: 'var(--ink)' }}
                                                            >
                                                                Cancel
                                                            </button>
                                                        </div>
                                                    </div>
                                                </div>
                                            ) : (
                                                <button
                                                    type="button"
                                                    onClick={() => startEdit(item)}
                                                    className="w-full text-left text-sm leading-snug hover:underline focus:outline-none"
                                                    style={{ color: 'var(--ink)' }}
                                                    title="Click to edit rule"
                                                >
                                                    {item.criteria}
                                                </button>
                                            )}
                                        </td>

                                        {!isEditing && (
                                            <>
                                                <td className="py-3 pr-2">
                                                    <SeverityPill severity={severity} />
                                                </td>
                                                <td className="relative py-3 text-right">
                                                    {isConfirmingDelete ? (
                                                        <div className="inline-flex items-center gap-1">
                                                            <button
                                                                type="button"
                                                                onClick={() => handleDelete(item._id)}
                                                                className="rounded-[var(--radius-sm)] px-2 py-1 text-xs font-medium text-white"
                                                                style={{ backgroundColor: 'var(--fail)' }}
                                                            >
                                                                Confirm
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => setConfirmDeleteId(null)}
                                                                className="rounded-[var(--radius-sm)] border px-2 py-1 text-xs"
                                                                style={{ borderColor: 'var(--border)', color: 'var(--ink)' }}
                                                            >
                                                                No
                                                            </button>
                                                        </div>
                                                    ) : (
                                                        <>
                                                            <button
                                                                type="button"
                                                                aria-label={`Actions for rule ${idx + 1}`}
                                                                aria-expanded={isMenuOpen}
                                                                onClick={() => setOpenMenuId(isMenuOpen ? null : item._id)}
                                                                className="rounded-[var(--radius-sm)] px-2 py-1 text-sm font-semibold opacity-100 transition focus:opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100"
                                                                style={{ color: 'var(--ink-muted)' }}
                                                            >
                                                                ⋯
                                                            </button>
                                                            {isMenuOpen && (
                                                                <div
                                                                    role="menu"
                                                                    className="absolute right-0 top-10 z-30 w-32 rounded-[var(--radius-sm)] border py-1 text-left shadow-lg"
                                                                    style={{
                                                                        backgroundColor: 'var(--surface)',
                                                                        borderColor: 'var(--border)',
                                                                    }}
                                                                >
                                                                    <button
                                                                        type="button"
                                                                        role="menuitem"
                                                                        onClick={() => startEdit(item)}
                                                                        className="block w-full px-3 py-1.5 text-xs hover:bg-[var(--surface-alt)]"
                                                                        style={{ color: 'var(--ink)' }}
                                                                    >
                                                                        Edit
                                                                    </button>
                                                                    <button
                                                                        type="button"
                                                                        role="menuitem"
                                                                        onClick={() => handleDuplicate(item)}
                                                                        className="block w-full px-3 py-1.5 text-xs hover:bg-[var(--surface-alt)]"
                                                                        style={{ color: 'var(--ink)' }}
                                                                    >
                                                                        Duplicate
                                                                    </button>
                                                                    <button
                                                                        type="button"
                                                                        role="menuitem"
                                                                        onClick={() => {
                                                                            setOpenMenuId(null);
                                                                            setConfirmDeleteId(item._id);
                                                                        }}
                                                                        className="block w-full px-3 py-1.5 text-xs hover:bg-[var(--fail-tint)]"
                                                                        style={{ color: 'var(--fail)' }}
                                                                    >
                                                                        Delete
                                                                    </button>
                                                                </div>
                                                            )}
                                                        </>
                                                    )}
                                                </td>
                                            </>
                                        )}
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                )}
            </div>
        </div>
    );
}

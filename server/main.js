import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { randomUUID } from 'crypto';
import { execFile } from 'child_process';
import { fileURLToPath } from 'url';
import { z } from "zod";
import { ObjectId } from 'mongodb';
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMcpServer } from './mcpServer.js';
import { createRunFullAudioAuditTool } from "./Tools/run_full_audio_audit.js";
import { createFetchHistoricalAuditTool } from "./Tools/fetch_historical_audit.js";
import { runFullAudioAudit } from './services/auditPipeline.js';
import { emitPipelineProgress, pipelineProgress } from './services/progressEmitter.js';
import {
    addQAChecklist,
    connectToDatabase,
    deleteQAChecklist,
    fetchQAChecklist,
    updateQAChecklist
} from "./services/dbService.js";
import { createChatCompletionWithFallback } from "./services/fallbackModelSelector.js";

const MAX_TOOL_ITERATIONS = 5;

const ChecklistItemSchema = z.object({
    criteria: z.string().trim().min(1, "Criteria must be a non-empty string."),
    severity: z.enum(["Critical", "Major", "Minor"]).optional().default("Major")
});

function formatToolForGroq(tool) {
    const zodSchema = tool.schema instanceof z.ZodType ? tool.schema : z.object(tool.schema);
    const jsonSchema = z.toJSONSchema(zodSchema);
    delete jsonSchema.$schema;

    return {
        type: "function",
        function: {
            name: tool.name,
            description: tool.description,
            parameters: jsonSchema
        }
    };
}

function checkFfmpegAvailable() {
    return new Promise((resolve) => {
        try {
            const child = execFile('ffmpeg', ['-version'], { timeout: 2000 }, (error) => {
                if (error) {
                    resolve({ ok: false, error: error.message });
                    return;
                }
                resolve({ ok: true });
            });
            child?.on?.('error', (error) => {
                resolve({ ok: false, error: error.message });
            });
        } catch (error) {
            resolve({ ok: false, error: error.message });
        }
    });
}

async function pingDatabaseWithTimeout(dbPromise, timeoutMs = 2000) {
    let timer;
    try {
        const timeoutPromise = new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error("MongoDB health ping timed out")), timeoutMs);
        });
        const db = await Promise.race([dbPromise, timeoutPromise]);
        if (typeof db?.command === 'function') {
            await Promise.race([db.command({ ping: 1 }), timeoutPromise]);
        } else if (typeof db?.admin === 'function') {
            await Promise.race([db.admin().ping(), timeoutPromise]);
        }
        return { ok: true };
    } catch (error) {
        return { ok: false, error: error.message };
    } finally {
        if (timer) {
            clearTimeout(timer);
        }
    }
}

function getSynthesisPrompt(toolName, toolPayload) {
    if (toolName === 'run_full_audio_audit' && toolPayload?.auditStatus === 'NO_INTERVIEW_FOUND') {
        return `You are a professional QA compliance assistant. The audio audit completed, but no valid interview conversation was found (for example: silent audio, dial tone, or an automated voicemail).

Write a concise, clear Markdown notice explaining that no interview was detected. Do NOT fabricate a PASS/FAIL compliance scorecard or invent checkpoints.`;
    }

    if (toolName === 'run_full_audio_audit') {
        return `You are a professional QA compliance auditor. Format the audit report into clean, highly readable Markdown using structured bullet points. DO NOT generate Markdown tables.

Format the output strictly as follows:

### Executive Summary
* **Overall Compliance:** \`PASS\`, \`FAIL\`, \`INSUFFICIENT_EVIDENCE\`, or \`NOT_APPLICABLE\`
* **Overview:** 1-2 concise sentences summarizing the recruiter's overall performance.

### Checkpoint-by-Checkpoint Findings
For each audited item, format as:
* **[Checkpoint Name]** — \`PASS\`, \`FAIL\`, \`INSUFFICIENT_EVIDENCE\`, or \`NOT_APPLICABLE\`
  * *Reasoning:* Detailed observation, context, and specific quotes from the transcript.

### Key Takeaways
* Bullet point 1 highlighting recurring strengths or mistakes.
* Bullet point 2 with clear, actionable recommendations.
* Bullet point 3 on script adherence.

Do not include database ObjectIDs, hex hashes, or raw record IDs in the final text.
Ensure each checkpoint uses a sub-bullet for reasoning with an empty line between checkpoints for clean readability.`;
    }

    return `You are a professional QA analytics assistant summarizing historical recruiter audit records. Format the historical performance overview into clean, readable Markdown using bullet points and bolded key metrics. DO NOT generate Markdown tables and DO NOT fabricate a single-call scorecard.

Include:
* Total records reviewed and date range (if available).
* Overall pass/fail/insufficient-evidence trends across the audits.
* Recurring strengths, missed checkpoints, and actionable coaching recommendations.

Do not include raw database ObjectIDs or hex hashes in the final text.`;
}

const ACCEPTED_AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.m4a', '.ogg', '.webm']);

const SEVERITY_ORDER = { Critical: 0, Major: 1, Minor: 2 };
const SEVERITY_WEIGHTS = { Critical: 3, Major: 2, Minor: 1 };

function formatAuditResponsePayload(payload) {
    if (!payload || typeof payload !== 'object') {
        return null;
    }
    const report = Array.isArray(payload.complianceReport)
        ? payload.complianceReport
        : Array.isArray(payload.report)
            ? payload.report
            : [];
    const applicable = report.filter((item) => item?.status !== 'NOT_APPLICABLE');
    let totalWeight = 0;
    let passedWeight = 0;
    for (const item of applicable) {
        const w = SEVERITY_WEIGHTS[item?.severity] || SEVERITY_WEIGHTS.Major;
        totalWeight += w;
        if (item?.status === 'PASS') passedWeight += w;
    }
    const computedPercent = totalWeight > 0
        ? Math.round((passedWeight / totalWeight) * 100)
        : (payload.auditStatus === 'NO_INTERVIEW_FOUND' ? 0 : null);
    const compliancePercent = Number.isFinite(payload.compliancePercent)
        ? payload.compliancePercent
        : computedPercent;

    const flaggedIssues = report
        .filter((item) => item?.status === 'FAIL' || item?.status === 'INSUFFICIENT_EVIDENCE')
        .sort((a, b) => (SEVERITY_ORDER[a?.severity] ?? 1) - (SEVERITY_ORDER[b?.severity] ?? 1));

    return {
        auditStatus: payload.auditStatus || (report.length > 0 ? 'COMPLETED' : 'NO_INTERVIEW_FOUND'),
        recruiterName: payload.recruiterName || 'Unknown',
        overallScore: payload.overallScore ?? null,
        compliancePercent,
        reportSummary: payload.reportSummary || '',
        complianceReport: report,
        flaggedIssues,
        isolatedTranscript: payload.isolatedTranscript || '',
        transcriptSegments: Array.isArray(payload.transcriptSegments) ? payload.transcriptSegments : [],
        auditDate: payload.auditDate || new Date().toISOString(),
        modelUsed: payload.modelUsed ?? null,
        persisted: Boolean(payload.persisted)
    };
}

function buildFallbackSummary(toolName, toolPayload, toolResult) {
    const rawText = toolResult?.content?.[0]?.text || '';
    if (toolName === 'run_full_audio_audit') {
        if (toolPayload?.auditStatus === 'NO_INTERVIEW_FOUND') {
            return `### No Interview Detected\n* **Status:** \`NO_INTERVIEW_FOUND\`\n* **Details:** ${toolPayload.status || 'Audio was processed, but no valid interview conversation was detected.'}`;
        }
        if (toolPayload) {
            const score = toolPayload.overallScore || 'N/A';
            const recruiter = toolPayload.recruiterName || 'Unknown';
            const summaryLine = toolPayload.reportSummary || toolPayload.status || 'Audit completed.';
            return `### Executive Summary\n* **Recruiter:** ${recruiter}\n* **Overall Compliance:** \`${score}\`\n* **Overview:** ${summaryLine}`;
        }
    }

    if (toolName === 'fetch_historical_audit') {
        if (toolPayload && typeof toolPayload.recordCount === 'number') {
            return `### Historical Audit Summary\n* **Records Found:** ${toolPayload.recordCount}\n* **Details:** Historical records were retrieved successfully.`;
        }
        if (rawText) {
            return rawText;
        }
    }

    return rawText || 'Tool execution completed successfully.';
}

export function createApp(deps = {}) {
    const app = express();

    const resolveDb = async () => {
        if (deps.db) return deps.db;
        const connector = deps.connectToDatabase || connectToDatabase;
        return await connector();
    };

    const runLLM = deps.runChatCompletion || createChatCompletionWithFallback;
    const progressBus = deps.pipelineProgress || pipelineProgress;
    const makeMcpServer = deps.createMcpServer || (() => createMcpServer(deps));

    const defaultAuditTool = createRunFullAudioAuditTool(deps.auditToolDeps || deps);
    const defaultHistoryTool = createFetchHistoricalAuditTool(deps.historyToolDeps || deps);

    const toolHandlers = deps.toolHandlers || {
        [defaultAuditTool.name]: defaultAuditTool,
        [defaultHistoryTool.name]: defaultHistoryTool
    };

    const allowedOrigins = (process.env.ALLOWED_ORIGIN || 'http://localhost:3000')
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean);

    app.use(cors({
        origin: allowedOrigins.length === 1 ? allowedOrigins[0] : allowedOrigins,
        methods: ['GET', 'POST', 'DELETE', 'PUT']
    }));
    app.use(express.json());

    const isWaitlistOnly = deps.waitlistOnly ?? (process.env.WAITLIST_ONLY === 'true');
    if (isWaitlistOnly) {
        const WAITLIST_ALLOWED_ROUTES = new Set([
            'GET /',
            'POST /api/demo-lead',
            'POST /api/audit-upload'
        ]);
        app.use((request, response, next) => {
            const key = `${request.method} ${request.path}`;
            if (request.method === 'OPTIONS' || WAITLIST_ALLOWED_ROUTES.has(key)) {
                return next();
            }
            return response.status(403).json({
                error: 'This endpoint is disabled in waitlist mode.'
            });
        });
    }

    // GET / - returns dependency-aware health status of the MCP server
    app.get('/', async (request, response) => {
        try {
            if (deps.checkHealth) {
                const customHealth = await deps.checkHealth();
                const isHealthy = customHealth.ok ?? (customHealth.status === 'online');
                return response.status(isHealthy ? 200 : 503).json({
                    status: isHealthy ? 'online' : 'degraded',
                    service: 'qa-auditor-mcp-server',
                    dependencies: customHealth.dependencies || {},
                    timestamp: new Date().toISOString()
                });
            }

            const [mongoHealth, ffmpegHealth] = await Promise.all([
                pingDatabaseWithTimeout(resolveDb(), 2000),
                checkFfmpegAvailable()
            ]);

            const groqHealth = {
                ok: Boolean(process.env.GROQ_API_KEY && process.env.GROQ_API_KEY.trim())
            };
            if (!groqHealth.ok) {
                groqHealth.error = "GROQ_API_KEY is not configured";
            }

            const dependencies = {
                mongodb: mongoHealth,
                groq: groqHealth,
                ffmpeg: ffmpegHealth
            };

            const allHealthy = mongoHealth.ok && groqHealth.ok && ffmpegHealth.ok;

            return response.status(allHealthy ? 200 : 503).json({
                status: allHealthy ? 'online' : 'degraded',
                service: 'qa-auditor-mcp-server',
                dependencies,
                timestamp: new Date().toISOString()
            });
        } catch (error) {
            return response.status(503).json({
                status: 'degraded',
                service: 'qa-auditor-mcp-server',
                dependencies: { error: error.message },
                timestamp: new Date().toISOString()
            });
        }
    });

    // POST /mcp - Stateless HTTP Streaming Transport endpoint
    app.post('/mcp', async (request, response) => {
        const server = makeMcpServer();
        const transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: undefined
        });

        response.on('close', () => {
            Promise.resolve(transport.close?.()).catch(() => {});
            Promise.resolve(server.close?.()).catch(() => {});
        });

        try {
            await server.connect(transport);
            await transport.handleRequest(request, response, request.body);
        } catch (error) {
            console.error("MCP Transport Error:", error);
            if (!response.headersSent) {
                response.status(500).send("Transport execution failed");
            }
        }
    });

    // POST /api/orchestrate
    app.post('/api/orchestrate', async (request, response) => {
        const { prompt, runId } = request.body || {};
        if (typeof prompt !== 'string' || !prompt.trim()) {
            return response.status(400).json({ error: "Prompt is required" });
        }

        const mcpTools = Object.values(toolHandlers).map(formatToolForGroq);

        try {
            const messages = [
                {
                    role: "system",
                    content: "You are an intelligent router for a QA auditing system. Use the provided tools to fetch data or run audits based on the user's request. When summarizing data from a tool, you must use clean Markdown formatting. Use bolding for key terms, line breaks between distinct records, and bullet points for readability. Never output a dense wall of text."
                },
                {
                    role: "user",
                    content: prompt
                }
            ];

            let lastToolUsed = null;
            let lastToolResult = null;
            let lastToolPayload = null;

            for (let iteration = 0; iteration < MAX_TOOL_ITERATIONS; iteration++) {
                const llmResponse = await runLLM({
                    messages,
                    tools: mcpTools,
                    tool_choice: "auto"
                });

                if (!llmResponse?.choices || llmResponse.choices.length === 0) {
                    console.error("Groq returned an unexpected payload format.");
                    return response.status(500).json({ error: "Received an empty or invalid response from Groq." });
                }

                const responseMessage = llmResponse.choices[0].message;
                const toolCalls = responseMessage?.tool_calls;

                if (!toolCalls || toolCalls.length === 0) {
                    if (!lastToolUsed) {
                        console.log("\n💬 Llama responded directly:", responseMessage?.content);
                        return response.json({
                            status: "Direct response",
                            text: responseMessage?.content || ""
                        });
                    }
                    break;
                }

                messages.push(responseMessage);

                for (const toolCall of toolCalls) {
                    const toolName = toolCall?.function?.name;
                    let toolArgs;

                    try {
                        toolArgs = JSON.parse(toolCall?.function?.arguments || '{}');
                    } catch {
                        return response.status(502).json({
                            error: `LLM returned malformed JSON arguments for tool '${toolName || 'unknown'}'.`
                        });
                    }

                    const selectedTool = toolHandlers[toolName];
                    if (!selectedTool) {
                        return response.status(502).json({
                            error: `LLM requested unknown tool - ${toolName}`
                        });
                    }

                    console.log(`\n🤖 Executing tool: ${toolName}`);
                    const toolResult = await selectedTool.handler(toolArgs, { runId });

                    if (toolResult?.isError) {
                        console.log("‼️Tool execution failed!\n");
                        return response.status(500).json({
                            error: toolResult.content?.[0]?.text || `Tool '${toolName}' execution failed.`
                        });
                    }

                    lastToolUsed = toolName;
                    lastToolResult = toolResult;
                    lastToolPayload = null;

                    const rawText = toolResult?.content?.[0]?.text;
                    if (typeof rawText === 'string') {
                        try {
                            lastToolPayload = JSON.parse(rawText);
                        } catch {
                            lastToolPayload = null;
                        }
                    }

                    messages.push({
                        role: 'tool',
                        tool_call_id: toolCall.id,
                        name: toolName,
                        content: JSON.stringify(toolResult)
                    });
                }
            }

            console.log("Synthesizing final report....\n");
            const synthesisSystemPrompt = getSynthesisPrompt(lastToolUsed, lastToolPayload);

            const finalResponse = await runLLM({
                temperature: 0.1,
                messages: [
                    ...messages,
                    {
                        role: 'system',
                        content: synthesisSystemPrompt
                    }
                ]
            });

            let finalSummary = finalResponse?.choices?.[0]?.message?.content?.trim() || "";
            if (!finalSummary) {
                finalSummary = buildFallbackSummary(lastToolUsed, lastToolPayload, lastToolResult);
            }

            const structuredAudit = lastToolUsed === 'run_full_audio_audit'
                ? formatAuditResponsePayload(lastToolPayload)
                : null;

            return response.json({
                status: 'Success',
                toolUsed: lastToolUsed,
                summary: finalSummary,
                rawData: lastToolResult,
                ...(structuredAudit ? { structuredAudit } : {})
            });
        } catch (error) {
            console.error("Orchestration error:", error);
            return response.status(500).json({ error: error.message || "Failed to run orchestrator" });
        }
    });

    // POST /api/audit-upload - direct offline audio file upload -> full QA audit pipeline
    app.post(
        '/api/audit-upload',
        express.raw({ type: () => true, limit: '30mb' }),
        async (request, response) => {
            const rawRunId = request.query?.runId || request.headers['x-run-id'];
            const runId = typeof rawRunId === 'string' && rawRunId.trim()
                ? rawRunId.trim().replace(/[^a-zA-Z0-9_-]/g, '')
                : randomUUID();
            const rawName = String(
                request.query?.filename || request.headers['x-file-name'] || 'upload.mp3'
            );
            const safeBaseName = path.basename(rawName).replace(/[^a-zA-Z0-9._-]/g, '_') || 'upload.mp3';
            const ext = path.extname(safeBaseName).toLowerCase();

            if (!ACCEPTED_AUDIO_EXTENSIONS.has(ext)) {
                return response.status(400).json({
                    error: `Unsupported audio format "${ext || 'unknown'}". Supported formats: .mp3, .wav, .m4a, .ogg, .webm.`
                });
            }

            if (!Buffer.isBuffer(request.body) || request.body.length === 0) {
                return response.status(400).json({ error: "Uploaded audio file is empty." });
            }

            const uploadDir = path.join(os.tmpdir(), `shadowqa-upload-${runId}-${randomUUID()}`);
            const uploadPath = path.join(uploadDir, `source${ext}`);
            const executeAudit = deps.runFullAudioAudit || runFullAudioAudit;
            const emit = deps.emitPipelineProgress || emitPipelineProgress;
            const logProgress = (statusText) => {
                console.log(`[UPLOAD PIPELINE STATUS]: ${statusText}`);
                emit(statusText, runId);
            };

            try {
                await fs.promises.mkdir(uploadDir, { recursive: true });
                await fs.promises.writeFile(uploadPath, request.body);

                const auditResult = await executeAudit(
                    `offline-upload://${safeBaseName}`,
                    logProgress,
                    {
                        ...(deps.pipelineDeps || {}),
                        runId,
                        localFilePaths: [uploadPath]
                    }
                );

                if (!auditResult || !auditResult.isSuccess) {
                    return response.status(500).json({
                        error: auditResult?.message || "Offline audio audit pipeline failed."
                    });
                }

                const structuredAudit = formatAuditResponsePayload(auditResult);
                return response.json({
                    status: 'Success',
                    sourceLabel: safeBaseName,
                    structuredAudit
                });
            } catch (error) {
                console.error("Offline upload audit error:", error);
                return response.status(500).json({
                    error: error.message || "Failed to process uploaded audio file."
                });
            } finally {
                await fs.promises.rm(uploadDir, { recursive: true, force: true }).catch(() => {});
            }
        }
    );

    // Dedicated endpoint for pipeline status updates (supports optional ?runId= scoping)
    app.get('/api/status', (request, response) => {
        const rawRunId = request.query?.runId;
        const runId = typeof rawRunId === 'string' && rawRunId.trim() ? rawRunId.trim() : null;
        const eventName = runId ? `status:${runId}` : 'status';

        response.setHeader('Content-Type', 'text/event-stream');
        response.setHeader('Cache-Control', 'no-cache');
        response.setHeader('Connection', 'keep-alive');
        response.flushHeaders?.();

        const sendUpdate = (text) => {
            response.write(`data: ${text}\n\n`);
        };

        progressBus.on(eventName, sendUpdate);

        request.on('close', () => {
            progressBus.off(eventName, sendUpdate);
        });
    });

    // Simple per-IP and per-email rate limiter for public demo lead endpoint
    const demoRateMap = new Map();
    const DEMO_RATE_WINDOW_MS = 15 * 60 * 1000;
    const DEMO_RATE_MAX = 10;

    function isDemoRateLimited(key) {
        const now = Date.now();
        const entry = demoRateMap.get(key);
        if (!entry || now > entry.resetAt) {
            demoRateMap.set(key, { count: 1, resetAt: now + DEMO_RATE_WINDOW_MS });
            return false;
        }
        entry.count += 1;
        return entry.count > DEMO_RATE_MAX;
    }

    // POST /api/demo-lead - save public landing page lead + initialize 50 free calls allowance
    app.post('/api/demo-lead', async (request, response) => {
        const { email, company, teamSize, website } = request.body || {};

        // Honeypot check
        if (typeof website === 'string' && website.trim().length > 0) {
            return response.status(200).json({ success: true, freeCallsRemaining: 50 });
        }

        const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
        const cleanCompany = typeof company === 'string' ? company.trim() : '';

        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEmail)) {
            return response.status(400).json({ error: "Enter a valid work email." });
        }
        if (!cleanCompany) {
            return response.status(400).json({ error: "Company or agency name is required." });
        }

        const clientIp = request.ip || request.socket?.remoteAddress || 'unknown';
        if (isDemoRateLimited(`ip:${clientIp}`) || isDemoRateLimited(`email:${cleanEmail}`)) {
            return response.status(429).json({
                error: "Too many demo requests. Please wait a few minutes and try again."
            });
        }

        try {
            const dbConnection = await resolveDb();
            const leadsCol = dbConnection.collection('leads');
            const existing = await leadsCol.findOne({ email: cleanEmail });
            if (!existing) {
                await leadsCol.insertOne({
                    email: cleanEmail,
                    company: cleanCompany,
                    teamSize: typeof teamSize === 'string' ? teamSize.trim() : '',
                    freeCallsRemaining: 50,
                    createdAt: new Date()
                });
            }
            return response.status(201).json({
                success: true,
                freeCallsRemaining: existing?.freeCallsRemaining ?? 50
            });
        } catch (error) {
            return response.status(503).json({
                error: "Could not save lead to database right now.",
                freeCallsRemaining: 50
            });
        }
    });

    // GET /api/usage - studio usage meter & free-calls-remaining
    app.get('/api/usage', async (request, response) => {
        const email = typeof request.query?.email === 'string'
            ? request.query.email.trim().toLowerCase()
            : '';
        try {
            const dbConnection = await resolveDb();
            const lead = email
                ? await dbConnection.collection('leads').findOne({ email })
                : await dbConnection.collection('leads').findOne({}, { sort: { createdAt: -1 } });
            const auditCount = await dbConnection.collection('historical_audits').countDocuments();
            return response.json({
                freeCallsRemaining: lead?.freeCallsRemaining ?? Math.max(0, 50 - auditCount),
                minutesUsed: auditCount * 3, // Estimated until real audio duration metering is added
                planLimit: 2000,
                isEstimated: true
            });
        } catch {
            return response.json({
                freeCallsRemaining: 50,
                minutesUsed: 0,
                planLimit: 2000,
                isEstimated: true
            });
        }
    });

    // GET /api/audits - list persisted historical audits for Calls & Agents dashboard
    app.get('/api/audits', async (request, response) => {
        try {
            const dbConnection = await resolveDb();
            const docs = await dbConnection
                .collection('historical_audits')
                .find({})
                .sort({ audit_date: -1 })
                .limit(50)
                .toArray();
            return response.json(docs);
        } catch (error) {
            return response.status(503).json({ error: "Failed to fetch audited calls." });
        }
    });

    // ==============
    // DB CRUD ROUTES
    // ==============

    // GET /api/qa-checklist - fetch QA Checklist
    app.get('/api/qa-checklist', async (request, response) => {
        try {
            const dbConnection = await resolveDb();
            const qaChecklist = await fetchQAChecklist(dbConnection);
            console.log(`📦 DB Fetch Success: Retrieved ${qaChecklist.length} checklist items.`);
            response.json(qaChecklist);
        } catch (error) {
            console.error("❌ Error fetching checklist from DB:", error);
            response.status(500).json({ error: "Failed to fetch QA checklist data." });
        }
    });

    // POST /api/qa-checklist - add a new checklist item
    app.post('/api/qa-checklist', async (request, response) => {
        const parsed = ChecklistItemSchema.safeParse(request.body);
        if (!parsed.success) {
            const details = parsed.error.issues.map(i => i.message).join('; ');
            return response.status(400).json({ error: details });
        }

        try {
            const dbConnection = await resolveDb();
            const result = await addQAChecklist(dbConnection, {
                criteria: parsed.data.criteria,
                severity: parsed.data.severity
            });
            return response.status(201).json({ success: true, id: result.insertedId });
        } catch (error) {
            return response.status(500).json({ error: "Failed to add new checklist criteria" });
        }
    });

    // PUT /api/qa-checklist/:id - update an existing checklist item
    app.put('/api/qa-checklist/:id', async (request, response) => {
        const rowId = request.params.id;
        if (!ObjectId.isValid(rowId)) {
            return response.status(400).json({ error: "Invalid checklist item ID." });
        }

        const parsed = ChecklistItemSchema.safeParse(request.body);
        if (!parsed.success) {
            const details = parsed.error.issues.map(i => i.message).join('; ');
            return response.status(400).json({ error: details });
        }

        try {
            const dbConnection = await resolveDb();
            const result = await updateQAChecklist(dbConnection, rowId, {
                criteria: parsed.data.criteria,
                severity: parsed.data.severity
            });
            if (result?.matchedCount === 0) {
                return response.status(404).json({ error: "Checklist item not found." });
            }
            return response.json({ success: true });
        } catch (error) {
            const status = error?.statusCode === 400 ? 400 : 500;
            return response.status(status).json({ error: status === 400 ? error.message : "Failed to update selected checklist criteria" });
        }
    });

    // DELETE /api/qa-checklist/:id - delete a checklist item
    app.delete('/api/qa-checklist/:id', async (request, response) => {
        const rowId = request.params.id;
        if (!ObjectId.isValid(rowId)) {
            return response.status(400).json({ error: "Invalid checklist item ID." });
        }

        try {
            const dbConnection = await resolveDb();
            const result = await deleteQAChecklist(dbConnection, rowId);
            if (result?.deletedCount === 0) {
                return response.status(404).json({ error: "Checklist item not found." });
            }
            return response.json({ success: true });
        } catch (error) {
            const status = error?.statusCode === 400 ? 400 : 500;
            return response.status(status).json({ error: status === 400 ? error.message : "Failed to delete selected checklist criteria" });
        }
    });

    return app;
}

const isMainEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMainEntrypoint) {
    const app = createApp();
    const PORT = process.env.PORT || 3001;
    app.listen(PORT, () => {
        console.log(`MCP Express Server running on http://localhost:${PORT}`);
    });
}

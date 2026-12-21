import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { ObjectId } from "mongodb";

import { createApp } from "../main.js";
import { createMcpServer } from "../mcpServer.js";
import { createFetchHistoricalAuditTool } from "../Tools/fetch_historical_audit.js";
import { createRunFullAudioAuditTool } from "../Tools/run_full_audio_audit.js";
import { pipelineProgress, emitPipelineProgress } from "../services/progressEmitter.js";
import {
    connectToDatabase,
    resetDbConnection,
    fetchQAChecklist
} from "../services/dbService.js";

function parseMcpBody(contentType, rawText) {
    if (contentType && contentType.includes("text/event-stream")) {
        const dataLines = rawText
            .split("\n")
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trim())
            .filter(Boolean);
        return JSON.parse(dataLines[dataLines.length - 1]);
    }
    return JSON.parse(rawText);
}

function createChecklistDbStub() {
    const items = new Map([
        ["507f1f77bcf86cd799439011", { _id: new ObjectId("507f1f77bcf86cd799439011"), criteria: "Existing rule" }]
    ]);
    const insertPayloads = [];

    return {
        insertPayloads,
        db: {
            command: async () => ({ ok: 1 }),
            collection(name) {
                assert.equal(name, "qa_checklist");
                return {
                    find: () => ({ toArray: async () => Array.from(items.values()) }),
                    insertOne: async (doc) => {
                        insertPayloads.push(doc);
                        const id = new ObjectId();
                        items.set(id.toString(), { _id: id, ...doc });
                        return { insertedId: id };
                    },
                    updateOne: async (filter, update) => {
                        const key = filter._id.toString();
                        if (!items.has(key)) return { matchedCount: 0, modifiedCount: 0 };
                        items.set(key, { ...items.get(key), ...update.$set });
                        return { matchedCount: 1, modifiedCount: 1 };
                    },
                    deleteOne: async (filter) => {
                        const key = filter._id.toString();
                        if (!items.has(key)) return { deletedCount: 0 };
                        items.delete(key);
                        return { deletedCount: 1 };
                    }
                };
            }
        }
    };
}

describe("serverAndTools integration & contract tests", () => {
    const originalEnv = {
        GROQ_API_KEY: process.env.GROQ_API_KEY,
        MONGODB_URI: process.env.MONGODB_URI
    };

    before(() => {
        delete process.env.GROQ_API_KEY;
        delete process.env.MONGODB_URI;
    });

    after(() => {
        if (originalEnv.GROQ_API_KEY !== undefined) process.env.GROQ_API_KEY = originalEnv.GROQ_API_KEY;
        else delete process.env.GROQ_API_KEY;
        if (originalEnv.MONGODB_URI !== undefined) process.env.MONGODB_URI = originalEnv.MONGODB_URI;
        else delete process.env.MONGODB_URI;
        resetDbConnection();
    });

    describe("offline startup & health check GET /", () => {
        it("creates app offline without GROQ_API_KEY/MONGODB_URI and reports 200 online vs 503 degraded", async () => {
            let healthy = true;
            const app = createApp({
                checkHealth: async () => ({
                    ok: healthy,
                    dependencies: {
                        mongodb: healthy ? "up" : "down",
                        groqConfigured: true,
                        ffmpeg: "up"
                    }
                })
            });

            const server = await new Promise((resolve) => {
                const s = app.listen(0, "127.0.0.1", () => resolve(s));
            });
            const baseUrl = `http://127.0.0.1:${server.address().port}`;

            try {
                const resOk = await fetch(`${baseUrl}/`);
                assert.equal(resOk.status, 200);
                const bodyOk = await resOk.json();
                assert.equal(bodyOk.status, "online");

                healthy = false;
                const resDeg = await fetch(`${baseUrl}/`);
                assert.equal(resDeg.status, 503);
                const bodyDeg = await resDeg.json();
                assert.equal(bodyDeg.status, "degraded");
            } finally {
                await new Promise((resolve) => server.close(resolve));
            }
        });
    });

    describe("POST /mcp stateless requests", () => {
        it("handles consecutive initialize, tools/list, and tools/call requests without already-connected errors", async () => {
            const customAuditTool = createRunFullAudioAuditTool({
                runFullAudioAudit: async (url) => ({
                    isSuccess: true,
                    auditStatus: "COMPLETED",
                    message: `Audited ${url}`,
                    recruiterName: "Hajira",
                    isolatedTranscript: "Hi",
                    overallScore: "PASS",
                    reportSummary: "Good",
                    report: [{ checkpoint: "Greeting", status: "PASS", reasoning: "Said hi" }],
                    modelUsed: "openai/gpt-oss-120b",
                    persisted: true
                })
            });
            const customHistTool = createFetchHistoricalAuditTool({
                db: {
                    collection: () => ({
                        find: () => ({
                            sort: () => ({
                                limit: () => ({
                                    toArray: async () => []
                                })
                            })
                        })
                    })
                }
            });

            const app = createApp({
                createMcpServer: () => createMcpServer({
                    runFullAudioAuditTool: customAuditTool,
                    fetchHistoricalAuditTool: customHistTool
                })
            });

            const server = await new Promise((resolve) => {
                const s = app.listen(0, "127.0.0.1", () => resolve(s));
            });
            const baseUrl = `http://127.0.0.1:${server.address().port}`;
            const headers = {
                "Content-Type": "application/json",
                "Accept": "application/json, text/event-stream"
            };

            try {
                // Request 1: initialize
                const r1 = await fetch(`${baseUrl}/mcp`, {
                    method: "POST",
                    headers,
                    body: JSON.stringify({
                        jsonrpc: "2.0",
                        id: 1,
                        method: "initialize",
                        params: {
                            protocolVersion: "2024-11-05",
                            capabilities: {},
                            clientInfo: { name: "test-client", version: "1.0.0" }
                        }
                    })
                });
                assert.equal(r1.status, 200);
                const p1 = parseMcpBody(r1.headers.get("content-type"), await r1.text());
                assert.equal(p1.id, 1);
                assert.ok(p1.result?.serverInfo?.name);

                // Request 2: tools/list
                const r2 = await fetch(`${baseUrl}/mcp`, {
                    method: "POST",
                    headers,
                    body: JSON.stringify({
                        jsonrpc: "2.0",
                        id: 2,
                        method: "tools/list",
                        params: {}
                    })
                });
                assert.equal(r2.status, 200);
                const p2 = parseMcpBody(r2.headers.get("content-type"), await r2.text());
                const toolNames = p2.result.tools.map((t) => t.name);
                assert.ok(toolNames.includes("run_full_audio_audit"));
                assert.ok(toolNames.includes("fetch_historical_audit"));

                // Request 3: tools/call
                const r3 = await fetch(`${baseUrl}/mcp`, {
                    method: "POST",
                    headers,
                    body: JSON.stringify({
                        jsonrpc: "2.0",
                        id: 3,
                        method: "tools/call",
                        params: {
                            name: "run_full_audio_audit",
                            arguments: { companyApiURL: "https://example.com/audio" }
                        }
                    })
                });
                assert.equal(r3.status, 200);
                const p3 = parseMcpBody(r3.headers.get("content-type"), await r3.text());
                assert.equal(p3.result.isError, false);
                const parsedToolText = JSON.parse(p3.result.content[0].text);
                assert.equal(parsedToolText.auditStatus, "COMPLETED");
                assert.equal(parsedToolText.overallScore, "PASS");
            } finally {
                await new Promise((resolve) => server.close(resolve));
            }
        });
    });

    describe("POST /api/orchestrate multi-tool loop, error codes & synthesis prompts", () => {
        it("validates z.toJSONSchema(), runs multi-tool loop, handles empty summary fallback, and branches synthesis prompts", async () => {
            let capturedTools = null;
            const synthesisPrompts = [];
            let scenario = "multi-tool";

            const mockAuditTool = {
                name: "run_full_audio_audit",
                description: "Run audio audit",
                schema: createRunFullAudioAuditTool().schema,
                handler: async (args) => ({
                    isError: false,
                    content: [{
                        type: "text",
                        text: JSON.stringify(
                            scenario === "no-interview"
                                ? { auditStatus: "NO_INTERVIEW_FOUND", status: "No interview found.", overallScore: "NOT_APPLICABLE" }
                                : { auditStatus: "COMPLETED", status: "Done", overallScore: "PASS", recruiterName: "Hajira", complianceReport: [] }
                        )
                    }]
                })
            };

            const mockHistTool = {
                name: "fetch_historical_audit",
                description: "Fetch history",
                schema: createFetchHistoricalAuditTool().schema,
                handler: async () => ({
                    isError: false,
                    content: [{ type: "text", text: JSON.stringify({ recordCount: 1, rawData: [{ recruiter: "Hajira", overall_score: "PASS" }] }) }]
                })
            };

            let callStep = 0;
            const app = createApp({
                toolHandlers: {
                    run_full_audio_audit: mockAuditTool,
                    fetch_historical_audit: mockHistTool
                },
                runChatCompletion: async (opts) => {
                    if (opts.tools) {
                        capturedTools = opts.tools;
                    } else {
                        const sysMsg = opts.messages.findLast((m) => m.role === "system")?.content || "";
                        synthesisPrompts.push(sysMsg);
                    }

                    if (scenario === "multi-tool") {
                        callStep += 1;
                        if (callStep === 1) {
                            return {
                                choices: [{
                                    message: {
                                        role: "assistant",
                                        tool_calls: [{
                                            id: "tc1",
                                            function: { name: "fetch_historical_audit", arguments: JSON.stringify({ recruiterName: "Hajira" }) }
                                        }]
                                    }
                                }]
                            };
                        }
                        if (callStep === 2) {
                            return {
                                choices: [{
                                    message: {
                                        role: "assistant",
                                        tool_calls: [{
                                            id: "tc2",
                                            function: { name: "run_full_audio_audit", arguments: JSON.stringify({ companyApiURL: "https://example.com/a" }) }
                                        }]
                                    }
                                }]
                            };
                        }
                        if (callStep === 3) {
                            return { choices: [{ message: { role: "assistant", content: "Ready to synthesize" } }] };
                        }
                        // Final synthesis call (no tools)
                        assert.equal(opts.tools, undefined, "Final synthesis call must omit tools");
                        return { choices: [{ message: { content: "" } }] }; // Trigger deterministic empty summary fallback
                    }

                    if (scenario === "no-interview" || scenario === "historical") {
                        callStep += 1;
                        if (callStep === 1) {
                            const fnName = scenario === "no-interview" ? "run_full_audio_audit" : "fetch_historical_audit";
                            const fnArgs = scenario === "no-interview"
                                ? { companyApiURL: "https://example.com/voicemail" }
                                : { recruiterName: "Hajira" };
                            return {
                                choices: [{
                                    message: {
                                        role: "assistant",
                                        tool_calls: [{ id: "tc", function: { name: fnName, arguments: JSON.stringify(fnArgs) } }]
                                    }
                                }]
                            };
                        }
                        if (callStep === 2) {
                            return { choices: [{ message: { role: "assistant", content: "done" } }] };
                        }
                        return { choices: [{ message: { content: "Synthesized output" } }] };
                    }

                    if (scenario === "bad-json") {
                        return {
                            choices: [{
                                message: {
                                    role: "assistant",
                                    tool_calls: [{ id: "tc", function: { name: "fetch_historical_audit", arguments: "{invalid-json" } }]
                                }
                            }]
                        };
                    }

                    if (scenario === "unknown-tool") {
                        return {
                            choices: [{
                                message: {
                                    role: "assistant",
                                    tool_calls: [{ id: "tc", function: { name: "delete_everything", arguments: "{}" } }]
                                }
                            }]
                        };
                    }
                }
            });

            const server = await new Promise((resolve) => {
                const s = app.listen(0, "127.0.0.1", () => resolve(s));
            });
            const baseUrl = `http://127.0.0.1:${server.address().port}`;

            try {
                // Missing prompt -> 400
                const badReq = await fetch(`${baseUrl}/api/orchestrate`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ prompt: "   " })
                });
                assert.equal(badReq.status, 400);

                // Multi-tool + z.toJSONSchema + empty finalSummary fallback
                callStep = 0;
                scenario = "multi-tool";
                const resMulti = await fetch(`${baseUrl}/api/orchestrate`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ prompt: "Check history and audit", runId: "orch-1" })
                });
                assert.equal(resMulti.status, 200);
                const dataMulti = await resMulti.json();
                assert.equal(dataMulti.toolUsed, "run_full_audio_audit");
                assert.ok(dataMulti.summary && dataMulti.summary.length > 0, "Empty finalSummary must have deterministic fallback");
                assert.ok(Array.isArray(capturedTools) && capturedTools.length === 2);
                for (const t of capturedTools) {
                    assert.equal(t.function.parameters.type, "object");
                    assert.equal(t.function.parameters.$schema, undefined);
                    assert.ok(t.function.parameters.properties);
                }
                assert.match(synthesisPrompts[0], /INSUFFICIENT_EVIDENCE/);

                // NO_INTERVIEW_FOUND synthesis branch
                callStep = 0;
                scenario = "no-interview";
                const resNoInt = await fetch(`${baseUrl}/api/orchestrate`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ prompt: "Audit voicemail" })
                });
                assert.equal(resNoInt.status, 200);
                assert.match(synthesisPrompts[1], /NO_INTERVIEW_FOUND|no valid interview|voicemail/i);
                assert.equal(synthesisPrompts[1].includes("Checkpoint-by-Checkpoint Findings"), false);

                // fetch_historical_audit synthesis branch
                callStep = 0;
                scenario = "historical";
                const resHist = await fetch(`${baseUrl}/api/orchestrate`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ prompt: "History for Hajira" })
                });
                assert.equal(resHist.status, 200);
                assert.match(synthesisPrompts[2], /historical|trend/i);
                assert.equal(synthesisPrompts[2].includes("Checkpoint-by-Checkpoint Findings"), false);

                // Malformed JSON tool arguments -> 502
                scenario = "bad-json";
                const resBadJson = await fetch(`${baseUrl}/api/orchestrate`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ prompt: "test" })
                });
                assert.equal(resBadJson.status, 502);

                // Unknown tool -> 502
                scenario = "unknown-tool";
                const resUnknown = await fetch(`${baseUrl}/api/orchestrate`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ prompt: "test" })
                });
                assert.equal(resUnknown.status, 502);
            } finally {
                await new Promise((resolve) => server.close(resolve));
            }
        });
    });

    describe("GET /api/status SSE scoping & listener cleanup", () => {
        it("isolates SSE updates per runId and removes listeners on disconnect", async () => {
            const app = createApp();
            const server = await new Promise((resolve) => {
                const s = app.listen(0, "127.0.0.1", () => resolve(s));
            });
            const port = server.address().port;

            const openSse = (runId) => new Promise((resolve) => {
                const chunks = [];
                const req = http.get(`http://127.0.0.1:${port}/api/status?runId=${runId}`, (res) => {
                    res.on("data", (buf) => chunks.push(buf.toString()));
                    resolve({ req, res, chunks });
                });
            });

            try {
                const clientA = await openSse("run-a");
                const clientB = await openSse("run-b");

                assert.equal(pipelineProgress.listenerCount("status:run-a"), 1);
                assert.equal(pipelineProgress.listenerCount("status:run-b"), 1);

                emitPipelineProgress("Step 1 for A", "run-a");
                await new Promise((r) => setTimeout(r, 50));

                assert.match(clientA.chunks.join(""), /data: Step 1 for A/);
                assert.equal(clientB.chunks.join("").includes("Step 1 for A"), false);

                clientA.req.destroy();
                clientB.req.destroy();
                await new Promise((r) => setTimeout(r, 50));

                assert.equal(pipelineProgress.listenerCount("status:run-a"), 0);
                assert.equal(pipelineProgress.listenerCount("status:run-b"), 0);
            } finally {
                await new Promise((resolve) => server.close(resolve));
            }
        });
    });

    describe("/api/qa-checklist CRUD validation", () => {
        it("enforces 400 on invalid bodies/ObjectIds, 404 on missing docs, 201 POST sanitized, and 200 PUT/DELETE", async () => {
            const { db, insertPayloads } = createChecklistDbStub();
            const app = createApp({ db });
            const server = await new Promise((resolve) => {
                const s = app.listen(0, "127.0.0.1", () => resolve(s));
            });
            const baseUrl = `http://127.0.0.1:${server.address().port}`;

            try {
                // POST invalid body -> 400
                const postBad = await fetch(`${baseUrl}/api/qa-checklist`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ criteria: "   ", extra: "bad" })
                });
                assert.equal(postBad.status, 400);

                // POST valid -> 201 + sanitized { criteria }
                const postOk = await fetch(`${baseUrl}/api/qa-checklist`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ criteria: "  Verify work authorization  ", injected: true })
                });
                assert.equal(postOk.status, 201);
                const postData = await postOk.json();
                assert.equal(postData.success, true);
                assert.ok(postData.id);
                assert.deepEqual(insertPayloads[0], { criteria: "Verify work authorization" });

                // PUT invalid ObjectId -> 400
                const putBadId = await fetch(`${baseUrl}/api/qa-checklist/not-an-objectid`, {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ criteria: "Updated" })
                });
                assert.equal(putBadId.status, 400);

                // PUT missing ObjectId -> 404
                const putMissing = await fetch(`${baseUrl}/api/qa-checklist/507f1f77bcf86cd799439099`, {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ criteria: "Updated" })
                });
                assert.equal(putMissing.status, 404);

                // PUT existing -> 200
                const putOk = await fetch(`${baseUrl}/api/qa-checklist/507f1f77bcf86cd799439011`, {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ criteria: "Updated rule" })
                });
                assert.equal(putOk.status, 200);

                // DELETE invalid ObjectId -> 400
                const delBadId = await fetch(`${baseUrl}/api/qa-checklist/xyz`, { method: "DELETE" });
                assert.equal(delBadId.status, 400);

                // DELETE missing ObjectId -> 404
                const delMissing = await fetch(`${baseUrl}/api/qa-checklist/507f1f77bcf86cd799439099`, { method: "DELETE" });
                assert.equal(delMissing.status, 404);

                // DELETE existing -> 200
                const delOk = await fetch(`${baseUrl}/api/qa-checklist/507f1f77bcf86cd799439011`, { method: "DELETE" });
                assert.equal(delOk.status, 200);
            } finally {
                await new Promise((resolve) => server.close(resolve));
            }
        });
    });

    describe("fetch_historical_audit & dbService contracts", () => {
        it("accepts named args in any order, escapes regex, rejects invalid dates, and projects { transcript: 0 }", async () => {
            let capturedQuery = null;
            let capturedOptions = null;
            let capturedSort = null;
            let capturedLimit = null;

            const fakeDb = {
                collection: (name) => {
                    assert.equal(name, "historical_audits");
                    return {
                        find: (query, options) => {
                            capturedQuery = query;
                            capturedOptions = options;
                            return {
                                sort: (s) => {
                                    capturedSort = s;
                                    return {
                                        limit: (l) => {
                                            capturedLimit = l;
                                            return {
                                                toArray: async () => [{ recruiter: ".*", overall_score: "PASS" }]
                                            };
                                        }
                                    };
                                }
                            };
                        }
                    };
                }
            };

            const tool = createFetchHistoricalAuditTool({ db: fakeDb });

            // Reversed key order + regex metacharacters
            const okRes = await tool.handler({
                endDate: "2026-08-31",
                limit: 10,
                startDate: "2026-08-01",
                recruiterName: ".*"
            });
            assert.equal(okRes.isError, false);
            assert.ok(capturedQuery.recruiter.$regex instanceof RegExp);
            assert.equal(capturedQuery.recruiter.$regex.test(".*"), true);
            assert.equal(capturedQuery.recruiter.$regex.test("Hajira"), false);
            assert.deepEqual(capturedOptions?.projection, { transcript: 0 });
            assert.deepEqual(capturedSort, { audit_date: -1 });
            assert.equal(capturedLimit, 10);

            // Invalid date format or impossible calendar date -> { isError: true }
            const badDate1 = await tool.handler({ recruiterName: "Hajira", startDate: "12345" });
            assert.equal(badDate1.isError, true);

            const badDate2 = await tool.handler({ recruiterName: "Hajira", startDate: "2026-02-30" });
            assert.equal(badDate2.isError, true);

            const invertedDates = await tool.handler({
                recruiterName: "Hajira",
                startDate: "2026-09-10",
                endDate: "2026-09-01"
            });
            assert.equal(invertedDates.isError, true);
        });

        it("deduplicates concurrent connectToDatabase() calls and throws from fetchQAChecklist on DB error", async () => {
            resetDbConnection();
            let connectCalls = 0;
            const fakeDb = { dbName: "qa_audits" };
            const fakeClientFactory = () => ({
                on: () => {},
                connect: async () => {
                    connectCalls += 1;
                    await new Promise((r) => setTimeout(r, 20));
                },
                db: () => fakeDb
            });

            const [db1, db2] = await Promise.all([
                connectToDatabase({ uri: "mongodb://127.0.0.1:27017", clientFactory: fakeClientFactory }),
                connectToDatabase({ uri: "mongodb://127.0.0.1:27017", clientFactory: fakeClientFactory })
            ]);
            assert.equal(connectCalls, 1);
            assert.equal(db1, fakeDb);
            assert.equal(db2, fakeDb);
            resetDbConnection();

            const brokenDb = {
                collection: () => ({
                    find: () => ({
                        toArray: async () => {
                            throw new Error("Collection read error");
                        }
                    })
                })
            };
            await assert.rejects(() => fetchQAChecklist(brokenDb), /Collection read error/);
        });
    });
});

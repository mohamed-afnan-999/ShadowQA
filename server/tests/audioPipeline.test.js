import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Readable } from "node:stream";

import { viewToDownloadDriveLink } from "../services/googleFileURLService.js";
import { validateRemoteUrl, fetchAndDownloadAudioChunks } from "../services/audioFetcher.js";
import { stitchAudioChunks } from "../services/audioStitcher.js";
import {
    optimizeAudioForWhisper,
    splitAudioForWhisper,
    formatCompactTimeline,
    transcribeAudio
} from "../services/audioService.js";
import {
    isRetryableModelError,
    createChatCompletionWithFallback
} from "../services/fallbackModelSelector.js";
import {
    computeOverallScore,
    runFullAudioAudit
} from "../services/auditPipeline.js";

const execFileAsync = promisify(execFile);

async function generateSyntheticAudio(filePath, { freq = 440, duration = 1, channels = 2, sampleRate = 44100, bitrate } = {}) {
    const args = [
        "-y",
        "-f", "lavfi",
        "-i", `sine=frequency=${freq}:duration=${duration}`,
        "-ac", String(channels),
        "-ar", String(sampleRate)
    ];
    if (bitrate) {
        args.push("-b:a", bitrate);
    }
    args.push(filePath);
    await execFileAsync("ffmpeg", args);
}

async function probeAudio(filePath) {
    const { stdout } = await execFileAsync("ffprobe", [
        "-v", "error",
        "-show_entries", "stream=codec_name,sample_rate,channels,bit_rate:format=duration",
        "-of", "json",
        filePath
    ]);
    return JSON.parse(stdout);
}

function createFakeDb({ checklist = [{ _id: "1", criteria: "Recruiter introduced self and company" }], recruiters = [{ name: "Hajira" }], insertError = null } = {}) {
    const insertedDocs = [];
    return {
        insertedDocs,
        collection(name) {
            if (name === "qa_checklist") {
                return {
                    find: () => ({ toArray: async () => checklist })
                };
            }
            if (name === "recruiters_list") {
                return {
                    find: () => ({ toArray: async () => recruiters })
                };
            }
            if (name === "historical_audits") {
                return {
                    insertOne: async (doc) => {
                        if (insertError) throw insertError;
                        insertedDocs.push(doc);
                        return { insertedId: `audit-${insertedDocs.length}` };
                    }
                };
            }
            throw new Error(`Unexpected collection: ${name}`);
        }
    };
}

function createMockGroqClient({
    transcription = {
        text: "Hi this is Hajira from Bizi Bees Outsourcing. Great, that works.",
        segments: [
            { start: 0.0, end: 2.0, text: "Hi this is Hajira from Bizi Bees Outsourcing." },
            { start: 4.5, end: 6.0, text: "Great, that works." }
        ]
    },
    isolationJson = {
        isolationStatus: "Success",
        isolatedTranscript: "[00:00 - 00:02] Hi this is Hajira from Bizi Bees Outsourcing.\n[unheard pause: 2.5s]\n[00:04 - 00:06] Great, that works."
    },
    auditJson = {
        recruiter_name: "Hajira",
        audit_report: [
            {
                checkpoint: "Recruiter introduced self and company",
                status: "PASS",
                reasoning: "Introduced self as Hajira from Bizi Bees Outsourcing."
            }
        ],
        report_summary: "Recruiter followed checklist."
    },
    onTranscribe,
    onChat
} = {}) {
    return {
        audio: {
            transcriptions: {
                create: async (opts) => {
                    if (onTranscribe) return onTranscribe(opts);
                    return transcription;
                }
            }
        },
        chat: {
            completions: {
                create: async (opts) => {
                    if (onChat) return onChat(opts);
                    const sys = opts.messages?.[0]?.content || "";
                    const content = sys.includes("audio editor") || sys.includes("isolationStatus")
                        ? JSON.stringify(isolationJson)
                        : JSON.stringify(auditJson);
                    return {
                        choices: [{ message: { content } }]
                    };
                }
            }
        }
    };
}

describe("audioPipeline integration & black-box tests", () => {
    let fixtureDir;
    let chunk1Wav;
    let chunk2Wav;
    let longMp3;

    before(async () => {
        fixtureDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "shadowqa-test-fixtures-"));
        chunk1Wav = path.join(fixtureDir, "chunk1.wav");
        chunk2Wav = path.join(fixtureDir, "chunk2.wav");
        longMp3 = path.join(fixtureDir, "long_6s.mp3");

        await generateSyntheticAudio(chunk1Wav, { freq: 440, duration: 1, channels: 2, sampleRate: 44100 });
        await generateSyntheticAudio(chunk2Wav, { freq: 880, duration: 1, channels: 2, sampleRate: 44100 });
        await generateSyntheticAudio(longMp3, { freq: 520, duration: 6, channels: 1, sampleRate: 16000, bitrate: "64k" });
    });

    after(async () => {
        if (fixtureDir) {
            await fs.promises.rm(fixtureDir, { recursive: true, force: true });
        }
    });

    describe("googleFileURLService", () => {
        it("cleans markdown wrappers and converts Google Drive view links", () => {
            const cleaned = viewToDownloadDriveLink('  "<https://drive.google.com/file/d/abc123_XY/view?usp=sharing>"  ');
            assert.equal(cleaned, "https://drive.google.com/uc?export=download&id=abc123_XY");
        });

        it("throws on empty or non-string input", () => {
            assert.throws(() => viewToDownloadDriveLink(""), /non-empty|invalid|url/i);
            assert.throws(() => viewToDownloadDriveLink(null), /non-empty|invalid|string|url/i);
        });
    });

    describe("audioFetcher SSRF & stream hygiene", () => {
        it("rejects loopback, link-local, private, localhost, and IPv6-mapped SSRF targets", () => {
            const blocked = [
                "http://127.0.0.1/audio",
                "http://169.254.169.254/latest/meta-data",
                "http://[::1]/audio",
                "http://[::ffff:127.0.0.1]/audio",
                "http://[::ffff:7f00:1]/audio",
                "http://localhost:3001/api",
                "http://10.0.0.5/internal",
                "http://192.168.1.10/internal",
                "http://172.16.0.1/internal",
                "ftp://example.com/file.mp3"
            ];
            for (const url of blocked) {
                assert.throws(() => validateRemoteUrl(url), `Expected SSRF rejection for ${url}`);
            }

            const ok = validateRemoteUrl("https://example.com/api/chunks");
            assert.equal(ok.hostname, "example.com");

            const allowedPrivate = validateRemoteUrl("http://127.0.0.1:4000/chunks", { allowPrivate: true });
            assert.equal(allowedPrivate.hostname, "127.0.0.1");
        });

        it("rejects redirect to private IP via beforeRedirect", async () => {
            const mockAxios = Object.assign(
                async (config) => {
                    if (typeof config.beforeRedirect === "function") {
                        config.beforeRedirect({ href: "http://127.0.0.1/secret.mp3" });
                    }
                    return { status: 200, headers: {}, data: Readable.from([Buffer.from("ok")]) };
                },
                {
                    get: async (url, config) => {
                        if (typeof config?.beforeRedirect === "function") {
                            config.beforeRedirect({ href: "http://169.254.169.254/latest" });
                        }
                        return { data: { success: true, data: [{ chunks: [] }] } };
                    }
                }
            );

            await assert.rejects(
                () => fetchAndDownloadAudioChunks("https://example.com/api", { axiosClient: mockAxios }),
                /169\.254\.169\.254|private|loopback|link-local|blocked|ssrf/i
            );
        });

        it("rejects 0-byte chunk, HTML interstitials, and cleans up standalone mkdtemp dir on failure", async () => {
            const beforeDirs = new Set(
                (await fs.promises.readdir(os.tmpdir())).filter((n) => n.startsWith("shadowqa-fetch-"))
            );

            // 1. HTML content-type rejection
            const htmlHeaderAxios = Object.assign(
                async () => ({
                    status: 200,
                    headers: { "content-type": "text/html; charset=utf-8" },
                    data: Readable.from([Buffer.from("<html>Virus scan warning</html>")])
                }),
                {
                    get: async () => ({
                        status: 200,
                        data: { success: true, data: [{ chunks: [{ url: "https://drive.google.com/file/d/file1/view" }] }] }
                    })
                }
            );

            await assert.rejects(
                () => fetchAndDownloadAudioChunks("https://example.com/api", { axiosClient: htmlHeaderAxios }),
                /html|interstitial|content-type/i
            );

            // 2. HTML sniffing with application/octet-stream
            const htmlBodyAxios = Object.assign(
                async () => ({
                    status: 200,
                    headers: { "content-type": "application/octet-stream" },
                    data: Readable.from([Buffer.from("<!DOCTYPE html><html><body>Drive interstitial</body></html>")])
                }),
                {
                    get: async () => ({
                        status: 200,
                        data: { success: true, data: [{ chunks: [{ url: "https://example.com/c1.mp3" }] }] }
                    })
                }
            );

            await assert.rejects(
                () => fetchAndDownloadAudioChunks("https://example.com/api", { axiosClient: htmlBodyAxios }),
                /html|interstitial/i
            );

            // 3. 0-byte chunk rejection + partial download cleanup
            let callCount = 0;
            const zeroByteAxios = Object.assign(
                async () => {
                    callCount += 1;
                    if (callCount === 1) {
                        return {
                            status: 200,
                            headers: { "content-type": "audio/mpeg" },
                            data: Readable.from([Buffer.from("ID3dummy")])
                        };
                    }
                    return {
                        status: 200,
                        headers: { "content-type": "audio/mpeg" },
                        data: Readable.from([])
                    };
                },
                {
                    get: async () => ({
                        status: 200,
                        data: {
                            success: true,
                            data: [{
                                chunks: [
                                    { url: "https://example.com/good.mp3" },
                                    { url: "https://example.com/empty.mp3" }
                                ]
                            }]
                        }
                    })
                }
            );

            await assert.rejects(
                () => fetchAndDownloadAudioChunks("https://example.com/api", { axiosClient: zeroByteAxios }),
                /0-byte|empty/i
            );

            const afterDirs = (await fs.promises.readdir(os.tmpdir())).filter((n) => n.startsWith("shadowqa-fetch-"));
            const leaked = afterDirs.filter((d) => !beforeDirs.has(d));
            assert.deepEqual(leaked, [], "Standalone mkdtemp dir must be removed on download failure");
        });
    });

    describe("FFmpeg stitching, Whisper conditioning & chunk splitting", () => {
        it("stitches chunks into isolated workDir and conditions to 16 kHz mono 64 kbps MP3", async () => {
            const workDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "shadowqa-fftest-"));
            try {
                const stitched = await stitchAudioChunks([chunk1Wav, chunk2Wav], { outputDir: workDir });
                assert.ok(stitched.startsWith(workDir), "Stitched file must live inside isolated workDir");
                assert.ok(fs.existsSync(stitched));

                const optimized = await optimizeAudioForWhisper(stitched, { outputDir: workDir });
                assert.ok(optimized.startsWith(workDir));
                assert.ok(optimized.endsWith(".mp3"));

                const probe = await probeAudio(optimized);
                const stream = probe.streams[0];
                assert.equal(stream.codec_name, "mp3");
                assert.equal(Number(stream.sample_rate), 16000);
                assert.equal(Number(stream.channels), 1);
                assert.ok(Number(stream.bit_rate) >= 56000 && Number(stream.bit_rate) <= 72000, `Unexpected bitrate: ${stream.bit_rate}`);
                assert.ok(Number(probe.format.duration) >= 1.8, `Expected ~2s stitched duration, got ${probe.format.duration}`);
            } finally {
                await fs.promises.rm(workDir, { recursive: true, force: true });
            }
        });

        it("splits > maxBytes MP3, merges segment timestamps with offsets, and cleans up standalone whisper_part_*.mp3", async () => {
            const splitWorkDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "shadowqa-split-"));
            const standaloneCopy = path.join(splitWorkDir, "input.mp3");
            await fs.promises.copyFile(longMp3, standaloneCopy);

            try {
                const { chunkPaths, offsetsSec } = await splitAudioForWhisper(standaloneCopy, {
                    maxBytes: 15000,
                    workDir: splitWorkDir
                });
                assert.ok(chunkPaths.length >= 2, `Expected >=2 parts, got ${chunkPaths.length}`);
                assert.equal(offsetsSec[0], 0);
                assert.ok(offsetsSec[1] > 0, "Second offset must be > 0");

                // Clean up split files before testing standalone transcribeAudio cleanup
                for (const p of chunkPaths) {
                    if (p !== standaloneCopy) await fs.promises.rm(p, { force: true });
                }

                let callIdx = 0;
                const groqClient = createMockGroqClient({
                    onTranscribe: async () => {
                        const idx = callIdx++;
                        return {
                            text: `Part ${idx}`,
                            segments: [{ start: 0.2, end: 1.0, text: `Part ${idx}` }]
                        };
                    }
                });

                const result = await transcribeAudio(standaloneCopy, {
                    groqClient,
                    connectToDatabase: async () => createFakeDb(),
                    getActiveRecruiters: async () => [{ name: "Ayesha" }],
                    maxBytes: 15000
                });

                assert.equal(result.transcribed, true);
                assert.ok(callIdx >= 2, "Expected multiple Groq transcription calls for split audio");
                assert.ok(result.transcription.segments.length >= 2);
                assert.ok(result.transcription.segments[1].start > 1.0, "Second chunk segment start should include cumulative offset");

                const remaining = await fs.promises.readdir(splitWorkDir);
                const partLeftovers = remaining.filter((f) => f.startsWith("whisper_part_"));
                assert.deepEqual(partLeftovers, [], "Standalone transcribeAudio must delete whisper_part_*.mp3 files");
            } finally {
                await fs.promises.rm(splitWorkDir, { recursive: true, force: true });
            }
        });
    });

    describe("transcribeAudio prompt, stream safety & error propagation", () => {
        it("uses a neutral vocabulary glossary prompt and closes stream on STT error", async () => {
            let capturedPrompt = "";
            let capturedStream = null;
            const groqClient = createMockGroqClient({
                onTranscribe: async (opts) => {
                    capturedPrompt = opts.prompt;
                    capturedStream = opts.file;
                    const err = new Error("Rate limit exceeded");
                    err.status = 429;
                    err.code = "rate_limit_exceeded";
                    throw err;
                }
            });

            const res = await transcribeAudio(longMp3, {
                groqClient,
                connectToDatabase: async () => createFakeDb(),
                getActiveRecruiters: async () => [{ name: "Hajira" }, { name: null }, { name: "Roobi Naz" }]
            });

            assert.equal(res.transcribed, false);
            assert.equal(res.transcription, null);
            assert.match(res.error, /Rate limit exceeded/);
            assert.equal(res.status, 429);
            assert.equal(res.code, "rate_limit_exceeded");
            assert.ok(capturedStream?.destroyed, "ReadStream must be destroyed in finally on STT error");
            assert.equal(capturedPrompt.includes("Ensure that"), false);
            assert.equal(capturedPrompt.includes("comapny"), false);
            assert.match(capturedPrompt, /Bizi Bees Outsourcing/);
            assert.match(capturedPrompt, /Hajira/);
            assert.match(capturedPrompt, /Roobi Naz/);
        });

        it("does not leak stream if DB connection throws before opening file stream", async () => {
            let openedBeforeDb = false;
            const groqClient = createMockGroqClient({
                onTranscribe: async (opts) => {
                    openedBeforeDb = opts.file != null;
                    return { text: "Hello", segments: [{ start: 0, end: 1, text: "Hello" }] };
                }
            });

            const res = await transcribeAudio(longMp3, {
                groqClient,
                connectToDatabase: async () => {
                    throw new Error("DB unreachable");
                }
            });

            assert.equal(res.transcribed, true);
            assert.equal(openedBeforeDb, true);
        });
    });

    describe("formatCompactTimeline, scoring & fallbackModelSelector", () => {
        it("emits preceding [unheard pause: X.Xs] markers and returns empty string for silent audio", () => {
            const timeline = formatCompactTimeline({
                text: "Hello? Great!",
                segments: [
                    { start: 0.0, end: 1.5, text: "Hello?" },
                    { start: 4.0, end: 5.2, text: "Great!" }
                ]
            });
            const lines = timeline.split("\n");
            assert.deepEqual(lines, [
                "[00:00 - 00:01] Hello?",
                "[unheard pause: 2.5s]",
                "[00:04 - 00:05] Great!"
            ]);

            assert.equal(formatCompactTimeline({ text: "   ", segments: [] }), "");
            assert.equal(formatCompactTimeline({ text: "Fallback text", segments: [] }), "[00:00 - 00:00] Fallback text");
        });

        it("computes deterministic overall scores without score inflation", () => {
            assert.equal(computeOverallScore([]), "FAIL");
            assert.equal(computeOverallScore([{ status: "NOT_APPLICABLE" }]), "NOT_APPLICABLE");
            assert.equal(
                computeOverallScore([{ status: "PASS" }, { status: "INSUFFICIENT_EVIDENCE" }]),
                "INSUFFICIENT_EVIDENCE"
            );
            assert.equal(
                computeOverallScore([{ status: "PASS" }, { status: "INSUFFICIENT_EVIDENCE" }, { status: "FAIL" }]),
                "FAIL"
            );
            assert.equal(
                computeOverallScore([{ status: "PASS" }, { status: "NOT_APPLICABLE" }]),
                "PASS"
            );
        });

        it("retries transient 429/503/404 errors and fails fast on 400/401/413", async () => {
            const attempted = [];
            const groqTransient = {
                chat: {
                    completions: {
                        create: async ({ model }) => {
                            attempted.push(model);
                            if (model === "m1") throw Object.assign(new Error("429"), { status: 429 });
                            if (model === "m2") throw Object.assign(new Error("503"), { status: 503 });
                            if (model === "m3") throw Object.assign(new Error("404"), { status: 404 });
                            return { choices: [{ message: { content: "ok" } }] };
                        }
                    }
                }
            };

            const res = await createChatCompletionWithFallback(
                { messages: [{ role: "user", content: "hi" }] },
                { groqClient: groqTransient, models: ["m1", "m2", "m3", "m4"], sleep: async () => {} }
            );
            assert.deepEqual(attempted, ["m1", "m2", "m3", "m4"]);
            assert.equal(res._fallbackMeta.modelUsed, "m4");
            assert.equal(res._fallbackMeta.fallbackTriggered, true);

            for (const status of [400, 401, 413]) {
                const calls = [];
                const groqFatal = {
                    chat: {
                        completions: {
                            create: async ({ model }) => {
                                calls.push(model);
                                throw Object.assign(new Error(`HTTP ${status}`), { status });
                            }
                        }
                    }
                };
                await assert.rejects(
                    () => createChatCompletionWithFallback(
                        { messages: [{ role: "user", content: "hi" }] },
                        { groqClient: groqFatal, models: ["m1", "m2"], sleep: async () => {} }
                    ),
                    new RegExp(String(status))
                );
                assert.deepEqual(calls, ["m1"], `Status ${status} must fail fast without trying m2`);
            }
        });
    });

    describe("runFullAudioAudit end-to-end & concurrency", () => {
        let server;
        let baseUrl;

        before(async () => {
            server = http.createServer((req, res) => {
                if (req.url === "/api/chunks-a" || req.url === "/api/chunks-b") {
                    const suffix = req.url.endsWith("-a") ? "1" : "2";
                    res.writeHead(200, { "Content-Type": "application/json" });
                    res.end(JSON.stringify({
                        success: true,
                        data: [{
                            chunks: [
                                { url: `${baseUrl}/audio/c1-${suffix}.wav` },
                                { url: `${baseUrl}/audio/c2-${suffix}.wav` }
                            ]
                        }]
                    }));
                    return;
                }
                if (req.url.startsWith("/audio/c1-")) {
                    res.writeHead(200, { "Content-Type": "audio/wav" });
                    fs.createReadStream(chunk1Wav).pipe(res);
                    return;
                }
                if (req.url.startsWith("/audio/c2-")) {
                    res.writeHead(200, { "Content-Type": "audio/wav" });
                    fs.createReadStream(chunk2Wav).pipe(res);
                    return;
                }
                res.writeHead(404);
                res.end();
            });
            await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
            const addr = server.address();
            baseUrl = `http://127.0.0.1:${addr.port}`;
        });

        after(async () => {
            if (server) {
                await new Promise((resolve) => server.close(resolve));
            }
        });

        it("runs Step 1-4 cleanly, checks Step 2/3 prompts, emits Audit complete! after DB save, and deletes runDir", async () => {
            const events = [];
            let step2UserPrompt = "";
            let step3SysPrompt = "";
            const fakeDb = createFakeDb();

            const groqClient = createMockGroqClient({
                onChat: async (opts) => {
                    const sys = opts.messages[0].content;
                    if (sys.includes("isolationStatus")) {
                        step2UserPrompt = opts.messages[1].content;
                        return {
                            choices: [{
                                message: {
                                    content: JSON.stringify({
                                        isolationStatus: "Success",
                                        isolatedTranscript: step2UserPrompt
                                    })
                                }
                            }]
                        };
                    }
                    step3SysPrompt = sys;
                    return {
                        choices: [{
                            message: {
                                content: JSON.stringify({
                                    recruiter_name: "Hajira",
                                    audit_report: [
                                        {
                                            checkpoint: "Recruiter introduced self and company",
                                            status: "INSUFFICIENT_EVIDENCE",
                                            reasoning: "Candidate reply unheard."
                                        }
                                    ],
                                    report_summary: "Needs clearer verification."
                                })
                            }
                        }]
                    };
                }
            });

            const runId = "e2e-clean-run";
            const result = await runFullAudioAudit(
                `${baseUrl}/api/chunks-a`,
                (msg) => {
                    events.push({ msg, dbCountAtEmit: fakeDb.insertedDocs.length });
                },
                {
                    runId,
                    allowPrivateUrls: true,
                    groqClient,
                    connectToDatabase: async () => fakeDb,
                    sleep: async () => {}
                }
            );

            assert.equal(result.isSuccess, true);
            assert.equal(result.auditStatus, "COMPLETED");
            assert.equal(result.overallScore, "INSUFFICIENT_EVIDENCE");
            assert.equal(result.persisted, true);
            assert.equal(result.recruiterName, "Hajira");
            assert.match(step2UserPrompt, /\[unheard pause: 2\.5s\]/);
            assert.match(step3SysPrompt, /three keys/);
            assert.match(step3SysPrompt, /report_summary/);
            assert.equal(step3SysPrompt.includes("report_sumary"), false);
            assert.match(step3SysPrompt, /INSUFFICIENT_EVIDENCE/);

            const auditCompleteEvent = events.find((e) => e.msg === "Audit complete!");
            assert.ok(auditCompleteEvent, "Expected 'Audit complete!' progress message");
            assert.equal(auditCompleteEvent.dbCountAtEmit, 1, "'Audit complete!' must be emitted after DB persistence");
            assert.equal(fs.existsSync(path.join(os.tmpdir(), `shadowqa-${runId}`)), false);
        });

        it("classifies silent/empty Whisper output as NO_INTERVIEW_FOUND with isSuccess: true", async () => {
            const groqClient = createMockGroqClient({
                transcription: { text: "   ", segments: [] }
            });
            const res = await runFullAudioAudit(
                `${baseUrl}/api/chunks-a`,
                () => {},
                {
                    runId: "silent-run",
                    allowPrivateUrls: true,
                    groqClient,
                    connectToDatabase: async () => createFakeDb(),
                    sleep: async () => {}
                }
            );
            assert.equal(res.isSuccess, true);
            assert.equal(res.auditStatus, "NO_INTERVIEW_FOUND");
            assert.equal(fs.existsSync(path.join(os.tmpdir(), "shadowqa-silent-run")), false);
        });

        it("guards against empty checklist, invalid Step 3 Zod status, and returns FAILED + cleans runDir on error", async () => {
            // 1. Empty checklist must fail
            const emptyChecklistRes = await runFullAudioAudit(
                `${baseUrl}/api/chunks-a`,
                () => {},
                {
                    runId: "empty-checklist-run",
                    allowPrivateUrls: true,
                    groqClient: createMockGroqClient(),
                    connectToDatabase: async () => createFakeDb({ checklist: [] }),
                    sleep: async () => {}
                }
            );
            assert.equal(emptyChecklistRes.isSuccess, false);
            assert.equal(emptyChecklistRes.auditStatus, "FAILED");
            assert.equal(fs.existsSync(path.join(os.tmpdir(), "shadowqa-empty-checklist-run")), false);

            // 2. Invalid Step 3 status fails Zod validation
            const badZodGroq = createMockGroqClient({
                auditJson: {
                    recruiter_name: "Hajira",
                    audit_report: [{ checkpoint: "Greeting", status: "MAYBE", reasoning: "unclear" }],
                    report_summary: "bad"
                }
            });
            const badZodRes = await runFullAudioAudit(
                `${baseUrl}/api/chunks-a`,
                () => {},
                {
                    runId: "bad-zod-run",
                    allowPrivateUrls: true,
                    groqClient: badZodGroq,
                    connectToDatabase: async () => createFakeDb(),
                    sleep: async () => {}
                }
            );
            assert.equal(badZodRes.isSuccess, false);
            assert.equal(badZodRes.auditStatus, "FAILED");
            assert.equal(fs.existsSync(path.join(os.tmpdir(), "shadowqa-bad-zod-run")), false);
        });

        it("handles DB persistence failure gracefully with persisted: false", async () => {
            const fakeDb = createFakeDb({ insertError: new Error("Atlas write timeout") });
            const res = await runFullAudioAudit(
                `${baseUrl}/api/chunks-a`,
                () => {},
                {
                    runId: "db-persist-fail",
                    allowPrivateUrls: true,
                    groqClient: createMockGroqClient(),
                    connectToDatabase: async () => fakeDb,
                    sleep: async () => {}
                }
            );
            assert.equal(res.isSuccess, true);
            assert.equal(res.auditStatus, "COMPLETED");
            assert.equal(res.persisted, false);
            assert.match(res.persistenceError || "", /Atlas write timeout/);
        });

        it("runs concurrent runFullAudioAudit calls without temp filename collision", async () => {
            const [resA, resB] = await Promise.all([
                runFullAudioAudit(`${baseUrl}/api/chunks-a`, () => {}, {
                    runId: "concurrent-a",
                    allowPrivateUrls: true,
                    groqClient: createMockGroqClient({
                        auditJson: {
                            recruiter_name: "RecruiterA",
                            audit_report: [{ checkpoint: "Intro", status: "PASS", reasoning: "ok" }],
                            report_summary: "A ok"
                        }
                    }),
                    connectToDatabase: async () => createFakeDb(),
                    sleep: async () => {}
                }),
                runFullAudioAudit(`${baseUrl}/api/chunks-b`, () => {}, {
                    runId: "concurrent-b",
                    allowPrivateUrls: true,
                    groqClient: createMockGroqClient({
                        auditJson: {
                            recruiter_name: "RecruiterB",
                            audit_report: [{ checkpoint: "Intro", status: "FAIL", reasoning: "missed" }],
                            report_summary: "B fail"
                        }
                    }),
                    connectToDatabase: async () => createFakeDb(),
                    sleep: async () => {}
                })
            ]);

            assert.equal(resA.isSuccess, true);
            assert.equal(resA.recruiterName, "RecruiterA");
            assert.equal(resA.overallScore, "PASS");

            assert.equal(resB.isSuccess, true);
            assert.equal(resB.recruiterName, "RecruiterB");
            assert.equal(resB.overallScore, "FAIL");

            assert.equal(fs.existsSync(path.join(os.tmpdir(), "shadowqa-concurrent-a")), false);
            assert.equal(fs.existsSync(path.join(os.tmpdir(), "shadowqa-concurrent-b")), false);
        });
    });
});

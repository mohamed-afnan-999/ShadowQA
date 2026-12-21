import { randomUUID } from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { z } from "zod";
import { fetchAndDownloadAudioChunks } from "./audioFetcher.js";
import {
    formatCompactTimeline,
    optimizeAudioForWhisper,
    transcribeAudio,
} from "./audioService.js";
import { stitchAudioChunks } from "./audioStitcher.js";
import { connectToDatabase, fetchQAChecklist } from "./dbService.js";
import { createChatCompletionWithFallback } from "./fallbackModelSelector.js";

export const IsolationResultSchema = z.object({
    isolationStatus: z.enum(["Success", "No Interview Found"]),
    isolatedTranscript: z.string().default(""),
});

export const SEVERITY_WEIGHTS = {
    Critical: 3,
    Major: 2,
    Minor: 1,
};

export const AuditItemSchema = z.object({
    checkpoint: z.string().min(1),
    status: z.enum(["PASS", "FAIL", "NOT_APPLICABLE", "INSUFFICIENT_EVIDENCE"]),
    severity: z.enum(["Critical", "Major", "Minor"]).optional().default("Major"),
    reasoning: z.string().min(1),
    start_time: z.number().nullable().optional().default(null),
    end_time: z.number().nullable().optional().default(null),
    quote: z.string().nullable().optional().default(null),
});

export function computeWeightedCompliance(auditReport) {
    if (!Array.isArray(auditReport) || auditReport.length === 0) {
        return null;
    }
    let totalWeight = 0;
    let passedWeight = 0;
    for (const item of auditReport) {
        if (item?.status === "NOT_APPLICABLE") continue;
        const weight = SEVERITY_WEIGHTS[item?.severity] || SEVERITY_WEIGHTS.Major;
        totalWeight += weight;
        if (item?.status === "PASS") {
            passedWeight += weight;
        }
    }
    if (totalWeight === 0) return null;
    return Math.round((passedWeight / totalWeight) * 100);
}

export const AuditResultSchema = z.object({
    recruiter_name: z.string().optional().default("Unknown"),
    audit_report: z.array(AuditItemSchema),
    report_summary: z.string().optional(),
    report_sumary: z.string().optional(),
});

export function computeOverallScore(auditReport) {
    if (!Array.isArray(auditReport) || auditReport.length === 0) {
        return "FAIL";
    }
    if (auditReport.some((item) => item.status === "FAIL")) {
        return "FAIL";
    }
    if (auditReport.some((item) => item.status === "INSUFFICIENT_EVIDENCE")) {
        return "INSUFFICIENT_EVIDENCE";
    }
    if (auditReport.every((item) => item.status === "NOT_APPLICABLE")) {
        return "NOT_APPLICABLE";
    }
    return "PASS";
}

// Helper function to strip markdown syntax from LLM responses and isolate JSON
const sanitizeJSONString = (rawString) => {
    if (typeof rawString !== "string") {
        return "";
    }
    const match = rawString.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
    if (match) {
        return match[0];
    }
    return rawString;
};

/**
 * Runs the complete Audio -> Isolate -> Audit pipeline sequentially.
 * @param {string} apiURL - The direct URL to company's internal API containing the links to the audio files.
 * @param {function} onProgress - Optional callback to send real-time status updates to the frontend.
 * @param {object} deps - Optional dependency injection overrides for testing/isolation.
 */
export async function runFullAudioAudit(apiURL, onProgress = () => {}, deps = {}) {
    const runId = deps?.runId || randomUUID();
    const runDir = path.join(os.tmpdir(), `shadowqa-${runId}`);

    const fetchChunksFn = deps.fetchAndDownloadAudioChunks || fetchAndDownloadAudioChunks;
    const stitchChunksFn = deps.stitchAudioChunks || stitchAudioChunks;
    const optimizeAudioFn = deps.optimizeAudioForWhisper || optimizeAudioForWhisper;
    const transcribeFn = deps.transcribeAudio || transcribeAudio;
    const formatTimelineFn = deps.formatCompactTimeline || formatCompactTimeline;
    const chatCompletionFn = deps.createChatCompletionWithFallback || createChatCompletionWithFallback;
    const connectDbFn = deps.connectToDatabase || connectToDatabase;
    const fetchChecklistFn = deps.fetchQAChecklist || fetchQAChecklist;

    const llmDeps = {};
    if (deps.groqClient) llmDeps.groqClient = deps.groqClient;
    if (deps.models) llmDeps.models = deps.models;
    if (deps.sleep) llmDeps.sleep = deps.sleep;

    try {
        await fs.promises.mkdir(runDir, { recursive: true });

        // ==========================================
        // STEP 1: DOWNLOAD (OR USE LOCAL), STITCH, CONDITION & TRANSCRIBE
        // ==========================================
        const hasLocalFiles = Array.isArray(deps.localFilePaths) && deps.localFilePaths.length > 0;
        let localFilePaths;

        if (hasLocalFiles) {
            onProgress("Preparing uploaded audio file...");
            localFilePaths = deps.localFilePaths;
        } else {
            onProgress("Downloading audio file...");
            localFilePaths = await fetchChunksFn(apiURL, {
                workDir: runDir,
                ...(deps.axiosClient ? { axiosClient: deps.axiosClient } : {}),
                ...(deps.allowPrivateUrls !== undefined
                    ? { allowPrivateUrls: deps.allowPrivateUrls }
                    : {}),
            });
        }

        let masterAudioFile;
        if (hasLocalFiles && localFilePaths.length === 1 && !deps.stitchAudioChunks) {
            masterAudioFile = localFilePaths[0];
        } else {
            onProgress("Stitching the audio files chunks together...");
            masterAudioFile = await stitchChunksFn(localFilePaths, {
                outputDir: runDir,
                ...(deps.ffmpegFactory ? { ffmpegFactory: deps.ffmpegFactory } : {}),
            });
        }

        if (!masterAudioFile) {
            throw new Error("Failed to fetch the downloaded master audio file.");
        }

        onProgress("Optimizing audio for Whisper...");
        const targetFile = await optimizeAudioFn(masterAudioFile, {
            outputDir: runDir,
            ...(deps.ffmpegFactory ? { ffmpegFactory: deps.ffmpegFactory } : {}),
        });

        onProgress("Transcribing audio with Whisper-AI...");
        const transcribeResult = await transcribeFn(targetFile, {
            workDir: runDir,
            ...(deps.groqClient ? { groqClient: deps.groqClient } : {}),
            ...(deps.connectToDatabase ? { connectToDatabase: deps.connectToDatabase } : {}),
            ...(deps.getActiveRecruiters ? { getActiveRecruiters: deps.getActiveRecruiters } : {}),
            ...(deps.maxBytes !== undefined ? { maxBytes: deps.maxBytes } : {}),
            ...(deps.ffprobeFn ? { ffprobeFn: deps.ffprobeFn } : {}),
            ...(deps.ffmpegFactory ? { ffmpegFactory: deps.ffmpegFactory } : {}),
        });

        if (!transcribeResult?.transcribed || !transcribeResult?.transcription) {
            throw new Error(transcribeResult?.error || "Transcription failed to generate text.");
        }

        // ==========================================
        // STEP 2: ISOLATE THE INTERVIEW SEGMENT
        // ==========================================
        const compactTimeline = formatTimelineFn(transcribeResult.transcription);
        if (!compactTimeline || !compactTimeline.trim()) {
            return {
                isSuccess: true,
                auditStatus: "NO_INTERVIEW_FOUND",
                message: "Audio processed, but no speech or valid interview was detected.",
                isolatedTranscript: "",
                overallScore: "NOT_APPLICABLE",
                report: null,
                reportSummary: "",
                recruiterName: "Unknown",
                modelUsed: null,
                fallbackTriggered: false,
                persisted: false,
            };
        }

        onProgress("Isolating core interview segment...");

        const isolationResponse = await chatCompletionFn(
            {
                temperature: 0.1,
                max_completion_tokens: 8192,
                messages: [
                    {
                        role: "system",
                        content: `You are a sophisticated, logical audio editor. Your job is to analyze the provided compact timeline transcript, which contains [MM:SS - MM:SS] timestamped speech lines and [unheard pause: X.Xs] markers representing silent intervals (often corresponding to an unheard candidate speaking on a one-sided recording).
Identify standard introductory phrases (e.g., 'Hi, this is...', 'am I speaking with...') as the definitive start marker of the interview, and conclusive phrases (e.g., 'Thank you for your time', 'I'll send an email shortly') as the termination point.
Extract and return the formal interview interaction while PRESERVING the [MM:SS - MM:SS] timestamps and [unheard pause: X.Xs] markers on the retained interview turns so downstream compliance auditing can evaluate turn-taking and pauses.
Completely remove dialing artifacts, automated voicemails, casual pre-interview small talk, and post-call administrative noise.

OUTPUT INSTRUCTIONS:
You must output strictly in JSON format. The JSON object must contain exactly two keys:
- "isolationStatus": Strictly "Success" or "No Interview Found".
- "isolatedTranscript": A string containing the isolated interview transcript with its [MM:SS - MM:SS] and [unheard pause: X.Xs] markers preserved (or "" if no interview was found).`,
                    },
                    {
                        role: "user",
                        content: compactTimeline,
                    },
                ],
                response_format: { type: "json_object" },
            },
            llmDeps
        );

        const rawIsolationString = isolationResponse?.choices?.[0]?.message?.content;
        if (typeof rawIsolationString !== "string" || !rawIsolationString.trim()) {
            throw new Error("Step 2 isolation LLM returned empty content.");
        }

        const parsedIsolationJson = JSON.parse(sanitizeJSONString(rawIsolationString));
        const isolationValidation = IsolationResultSchema.safeParse(parsedIsolationJson);
        if (!isolationValidation.success) {
            throw new Error(`Invalid Step 2 isolation JSON: ${isolationValidation.error.message}`);
        }
        const isolationData = isolationValidation.data;
        const isolationMeta = isolationResponse?._fallbackMeta || {
            modelUsed: null,
            fallbackTriggered: false,
        };

        if (isolationData.isolationStatus !== "Success" || !isolationData.isolatedTranscript.trim()) {
            return {
                isSuccess: true,
                auditStatus: "NO_INTERVIEW_FOUND",
                message: "Audio processed, but no valid interview was found (e.g., automated voicemail).",
                isolatedTranscript: "",
                overallScore: "NOT_APPLICABLE",
                report: null,
                reportSummary: "",
                recruiterName: "Unknown",
                modelUsed: isolationMeta.modelUsed ?? null,
                fallbackTriggered: Boolean(isolationMeta.fallbackTriggered),
                persisted: false,
            };
        }

        // ==========================================
        // STEP 3: RUN COMPLIANCE AUDIT
        // ==========================================
        onProgress("Running QA compliance audit...");

        const dbConnection = await connectDbFn();
        const rawChecklist = await fetchChecklistFn(dbConnection);

        if (!Array.isArray(rawChecklist) || rawChecklist.length === 0) {
            throw new Error("QA checklist is empty or unavailable; cannot run compliance audit.");
        }

        const formattedChecklistPrompt = rawChecklist
            .map((item, index) => `${index + 1}. [${item.severity || "Major"}] ${item.criteria}`)
            .join("\n");

        const auditResponse = await chatCompletionFn(
            {
                temperature: 0.1,
                max_completion_tokens: 8192,
                messages: [
                    {
                        role: "system",
                        content: `You are an automated Quality Assurance (QA) Officer auditing a recruiter's interview transcript.
Your task is to systematically evaluate whether the recruiter adhered to mandatory compliance guidelines.

CRITICAL CONSTRAINT - ONE-SIDED TRANSCRIPT & PAUSE EVIDENCE:
The transcript may only contain the recruiter's voice along with [MM:SS - MM:SS] timestamps and [unheard pause: X.Xs] markers.
- Use [unheard pause: X.Xs] markers immediately preceding recruiter acknowledgments or follow-up questions as turn-taking evidence that the candidate responded in the silent channel (e.g., recruiter asks about work authorization -> [unheard pause: 3.4s] -> recruiter says "Great, that works perfectly" -> PASS).
- Distinguish continuous recruiter monologues (no [unheard pause: X.Xs] gap between recruiter utterances) from genuine turn-taking pauses.
- Do NOT fabricate candidate answers when evidence is missing or ambiguous. Output "INSUFFICIENT_EVIDENCE" whenever a checkpoint is neither clearly satisfied nor clearly failed due to missing or unheard candidate context.
- Output "NOT_APPLICABLE" only when the checkpoint genuinely does not apply to this call.

QA Checklist:
${formattedChecklistPrompt}

OUTPUT INSTRUCTIONS:
You must output strictly in JSON format. The JSON object must contain three keys:
1. "recruiter_name": The name of the recruiter conducting the interview (infer from introductions, e.g., 'Hi, this is Hajira'). If unknown, output "Unknown".
2. "audit_report": An array of objects. Each object must have:
   - "checkpoint": The name of the checkpoint.
   - "severity": Strictly "Critical", "Major", or "Minor" (matching the checklist item).
   - "status": Strictly use "PASS", "FAIL", "NOT_APPLICABLE", or "INSUFFICIENT_EVIDENCE".
   - "reasoning": A brief explanation justifying the status, citing observed speech or [unheard pause: X.Xs] cues.
   - "start_time": Number (seconds from start of recording where the evidence begins, e.g., 14.2) or null if no matching moment exists.
   - "end_time": Number (seconds where the evidence ends) or null if no matching moment exists.
   - "quote": Exact short quote from the transcript supporting the finding, or null if none.
3. "report_summary": A concise summary of the recruiter's compliance with the checklist and performance.`,
                    },
                    {
                        role: "user",
                        content: isolationData.isolatedTranscript,
                    },
                ],
                response_format: { type: "json_object" },
            },
            llmDeps
        );

        const rawAuditString = auditResponse?.choices?.[0]?.message?.content;
        if (typeof rawAuditString !== "string" || !rawAuditString.trim()) {
            throw new Error("Step 3 audit LLM returned empty content.");
        }

        const parsedAuditJson = JSON.parse(sanitizeJSONString(rawAuditString));
        const auditValidation = AuditResultSchema.safeParse(parsedAuditJson);
        if (!auditValidation.success) {
            throw new Error(`Invalid Step 3 audit JSON: ${auditValidation.error.message}`);
        }
        const auditData = auditValidation.data;

        const recruiterName = auditData.recruiter_name?.trim() || "Unknown";
        const reportSummary = (auditData.report_summary ?? auditData.report_sumary ?? "").trim();
        const overallScore = computeOverallScore(auditData.audit_report);
        const compliancePercent = computeWeightedCompliance(auditData.audit_report);
        const rawSegments = Array.isArray(transcribeResult?.transcription?.segments)
            ? transcribeResult.transcription.segments
            : [];
        const transcriptSegments = rawSegments.map((seg) => ({
            speaker: seg.speaker || "Agent",
            start: Number.isFinite(seg.start) ? seg.start : 0,
            end: Number.isFinite(seg.end) ? seg.end : 0,
            text: String(seg.text || "").trim(),
        })).filter((seg) => seg.text.length > 0);

        const auditMeta = auditResponse?._fallbackMeta || {};
        const modelUsed = auditMeta.modelUsed || isolationMeta.modelUsed || null;
        const fallbackTriggered = Boolean(
            isolationMeta.fallbackTriggered || auditMeta.fallbackTriggered
        );

        // ==========================================
        // STEP 4: SAVE TO DATABASE (before "Audit complete!")
        // ==========================================
        onProgress("Saving audit results to database...");

        let persisted = false;
        let persistenceError;

        try {
            const db = dbConnection || (await connectDbFn());
            const collection = db.collection("historical_audits");

            const auditRecord = {
                recruiter: recruiterName,
                audit_date: new Date(),
                source_api: apiURL,
                overall_score: overallScore,
                compliance_percent: compliancePercent,
                report_summary: reportSummary,
                report: auditData.audit_report,
                transcript: isolationData.isolatedTranscript,
                transcript_segments: transcriptSegments,
                model_used: modelUsed,
                fallback_triggered: fallbackTriggered,
            };

            await collection.insertOne(auditRecord);
            persisted = true;
            onProgress("Audit saved to database successfully!");
        } catch (dbError) {
            persisted = false;
            persistenceError = dbError?.message || "Unknown database persistence error.";
            console.error("Failed to save to database:", dbError);
            onProgress("Warning: Audit completed but failed to save to database.");
        }

        onProgress("Audit complete!");

        return {
            isSuccess: true,
            auditStatus: "COMPLETED",
            message: "Audit completed successfully.",
            recruiterName,
            isolatedTranscript: isolationData.isolatedTranscript,
            transcriptSegments,
            overallScore,
            compliancePercent,
            reportSummary,
            report: auditData.audit_report,
            modelUsed,
            fallbackTriggered,
            persisted,
            ...(persistenceError ? { persistenceError } : {}),
        };
    } catch (error) {
        console.error("Audit Pipeline Error:", error);
        return {
            isSuccess: false,
            auditStatus: "FAILED",
            message: `Audit Pipeline failed: ${error.message}`,
            report: null,
        };
    } finally {
        await fs.promises.rm(runDir, { recursive: true, force: true }).catch(() => {});
    }
}

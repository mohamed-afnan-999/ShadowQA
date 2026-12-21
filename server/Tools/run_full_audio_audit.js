import { z } from "zod";
import { runFullAudioAudit } from "../services/auditPipeline.js";
import { emitPipelineProgress } from "../services/progressEmitter.js";

const runFullAudioAuditSchema = {
    companyApiURL: z.string().trim().min(1).describe("The direct URL or API link provided by the user.")
};

const runFullAudioAuditInputValidator = z.object(runFullAudioAuditSchema);

export function createRunFullAudioAuditTool(deps = {}) {
    return {
        name: "run_full_audio_audit",
        description: "Runs the complete QA audit pipeline. It accepts a direct API link containing audio chunks, downloads them, stitches them, transcribes them, and evaluates the interview against standard compliance checklists.",
        schema: runFullAudioAuditSchema,
        handler: async (args, context = {}) => {
            try {
                console.log("Raw args received in tool handler:", args);

                const parsed = runFullAudioAuditInputValidator.safeParse(args);
                if (!parsed.success) {
                    const details = parsed.error.issues.map(issue => issue.message).join('; ');
                    return {
                        isError: true,
                        content: [
                            {
                                type: 'text',
                                text: `Invalid arguments for run_full_audio_audit: ${details}`
                            }
                        ]
                    };
                }

                const { companyApiURL } = parsed.data;
                const runId = context?.runId;
                const emit = deps.emitPipelineProgress || emitPipelineProgress;

                const logProgress = (statusText) => {
                    console.log(`[PIPELINE STATUS]: ${statusText}`);
                    emit(statusText, runId);
                };

                const executeAudit = deps.runFullAudioAudit || runFullAudioAudit;
                const pipelineDeps = runId
                    ? { ...(deps.pipelineDeps || {}), runId }
                    : deps.pipelineDeps;

                const auditResult = await executeAudit(companyApiURL, logProgress, pipelineDeps);

                if (!auditResult || !auditResult.isSuccess) {
                    return {
                        isError: true,
                        content: [
                            {
                                type: 'text',
                                text: `Audit pipeline failed -> ${auditResult?.message || 'Unknown error'}`
                            }
                        ]
                    };
                }

                return {
                    isError: false,
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({
                                status: auditResult.message,
                                auditStatus: auditResult.auditStatus ?? (auditResult.report ? 'COMPLETED' : 'NO_INTERVIEW_FOUND'),
                                recruiterName: auditResult.recruiterName ?? "Unknown",
                                overallScore: auditResult.overallScore ?? null,
                                reportSummary: auditResult.reportSummary ?? "",
                                isolatedTranscript: auditResult.isolatedTranscript ?? "",
                                complianceReport: auditResult.report ?? null,
                                modelUsed: auditResult.modelUsed ?? null,
                                persisted: Boolean(auditResult.persisted)
                            }, null, 2)
                        }
                    ]
                };
            } catch (error) {
                console.error(`Macro-Tool Error: ${error.message}`);
                return {
                    isError: true,
                    content: [
                        {
                            type: 'text',
                            text: `Failed to execute the audio audit pipeline: ${error.message}`
                        }
                    ]
                };
            }
        }
    };
}

export const runFullAudioAuditTool = createRunFullAudioAuditTool();

import Groq from "groq-sdk";

// Priority list of active Groq models
export const FALLBACK_MODELS = [
    "openai/gpt-oss-120b",
    "qwen/qwen3.6-27b",
    "openai/gpt-oss-20b",
];

const NON_RETRYABLE_STATUSES = new Set([400, 401, 403, 413, 422]);
const RETRYABLE_STATUSES = new Set([404, 408, 429, 500, 502, 503, 504]);
const RETRYABLE_NETWORK_CODES = new Set([
    "ECONNRESET",
    "ETIMEDOUT",
    "ENOTFOUND",
    "EAI_AGAIN",
    "ECONNREFUSED",
    "UND_ERR_CONNECT_TIMEOUT",
]);

function getGroqClient() {
    if (!process.env.GROQ_API_KEY) {
        throw new Error("Missing GROQ_API_KEY environment variable.");
    }
    return new Groq({ apiKey: process.env.GROQ_API_KEY });
}

export function isRetryableModelError(error) {
    if (!error) return false;

    const status = error?.status ?? error?.statusCode ?? error?.response?.status;
    if (typeof status === "number") {
        if (NON_RETRYABLE_STATUSES.has(status)) return false;
        if (RETRYABLE_STATUSES.has(status)) return true;
        if (status >= 400 && status < 500) return false;
        if (status >= 500) return true;
    }

    const code = error?.code ?? error?.error?.error?.code ?? error?.error?.code ?? error?.cause?.code;
    if (typeof code === "string" && RETRYABLE_NETWORK_CODES.has(code)) {
        return true;
    }

    if (error?.name === "APIConnectionError" || error?.name === "APIConnectionTimeoutError") {
        return true;
    }

    return false;
}

// Helper function to cycle through active models on transient/model errors
export async function createChatCompletionWithFallback(baseOptions, deps = {}) {
    const groqClient = deps.groqClient || getGroqClient();
    const models = Array.isArray(deps.models) && deps.models.length > 0 ? deps.models : FALLBACK_MODELS;
    const sleep = deps.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));

    for (let idx = 0; idx < models.length; idx++) {
        const currentModel = models[idx];
        try {
            const requestOptions = { ...baseOptions, model: currentModel };
            const response = await groqClient.chat.completions.create(requestOptions);

            if (response && typeof response === "object") {
                response._fallbackMeta = {
                    modelUsed: currentModel,
                    fallbackTriggered: idx > 0,
                };
            }

            return response;
        } catch (error) {
            const statusOrCode = error?.error?.error?.code || error?.status || error?.code || "unknown";

            if (!isRetryableModelError(error)) {
                throw error;
            }

            console.warn(`⚠️ Model ${currentModel} failed (${statusOrCode}).`);

            if (idx === models.length - 1) {
                const finalError = new Error(`All fallback models failed. Last error: ${error.message}`);
                finalError.cause = error;
                if (error?.status !== undefined) finalError.status = error.status;
                if (error?.code !== undefined) finalError.code = error.code;
                throw finalError;
            }

            const jitterMs = Math.floor(Math.random() * 50);
            const backoffMs = 200 * (idx + 1) + jitterMs;
            await sleep(backoffMs);
        }
    }
}

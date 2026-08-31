import Groq from 'groq-sdk';

const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });

// Helper function to cycle through active models if a 404/429 occurs
export async function createChatCompletionWithFallback(baseOptions) {
    // Priority list of active Groq models (August 2026)
    const fallbackModels = [
        "openai/gpt-oss-120b",
        "qwen/qwen3.6-27b",
        "openai/gpt-oss-20b"
    ];

    for (const currentModel of fallbackModels) {
        try {
            // Merge the specific options (messages, tools, etc.) with the current fallback model
            const requestOptions = { ...baseOptions, model: currentModel };
            return await groq.chat.completions.create(requestOptions);
        } catch (error) {
            console.warn(`⚠️ Model ${currentModel} failed (${error?.error?.error?.code || error.status}). Routing to next...`);
            
            // If it is the last model in the array and it fails, throw the error to the outer block
            if (currentModel === fallbackModels[fallbackModels.length - 1]) {
                throw new Error(`All fallback models failed. Last error: ${error.message}`);
            }
        }
    }
}
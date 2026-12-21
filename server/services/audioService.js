import { randomUUID } from "crypto";
import ffmpeg from "fluent-ffmpeg";
import fs from "fs";
import Groq from "groq-sdk";
import path from "path";
import { connectToDatabase, getActiveRecruiters } from "./dbService.js";

export const DEFAULT_MAX_WHISPER_BYTES = 20 * 1024 * 1024; // 20 MB ceiling under Groq's 25 MB limit

function getGroqClient() {
    if (!process.env.GROQ_API_KEY) {
        throw new Error("Missing GROQ_API_KEY environment variable.");
    }
    return new Groq({ apiKey: process.env.GROQ_API_KEY });
}

function defaultFfprobe(filePath) {
    return new Promise((resolve, reject) => {
        ffmpeg.ffprobe(filePath, (err, metadata) => {
            if (err) return reject(err);
            resolve(metadata);
        });
    });
}

async function probeDurationSec(filePath, ffprobeFn, fallbackSec) {
    try {
        const meta = await ffprobeFn(filePath);
        const dur = Number(meta?.format?.duration);
        if (Number.isFinite(dur) && dur > 0) {
            return dur;
        }
    } catch {
        // Fallback to CBR size estimate below
    }
    return fallbackSec;
}

function formatTimestamp(seconds) {
    const safeSec = Math.max(0, Number.isFinite(seconds) ? Math.floor(seconds) : 0);
    const mins = Math.floor(safeSec / 60);
    const secs = safeSec % 60;
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export const optimizeAudioForWhisper = async (inputFilePath, options = {}) => {
    if (typeof inputFilePath !== "string" || !inputFilePath.trim()) {
        throw new Error("Input file path is required.");
    }

    try {
        await fs.promises.access(inputFilePath, fs.constants.R_OK);
    } catch {
        throw new Error("Input file does not exist.");
    }

    const outputDir = options.outputDir || path.dirname(inputFilePath);
    await fs.promises.mkdir(outputDir, { recursive: true });

    const tempFileName = `optimized_${randomUUID()}.mp3`;
    const outputFilePath = path.join(outputDir, tempFileName);
    const ffmpegFactory = options.ffmpegFactory || ffmpeg;

    return new Promise((resolve, reject) => {
        ffmpegFactory(inputFilePath)
            .audioFrequency(16000) // Force 16 kHz sample rate
            .audioChannels(1) // Force mono (1 channel)
            .audioBitrate("64k") // Compress to 64 kbps MP3
            .format("mp3")
            .on("end", () => {
                resolve(outputFilePath);
            })
            .on("error", async (err) => {
                await fs.promises.unlink(outputFilePath).catch(() => {});
                reject(err);
            })
            .save(outputFilePath);
    });
};

export const splitAudioForWhisper = async (mp3Path, options = {}) => {
    const maxBytes = options.maxBytes ?? DEFAULT_MAX_WHISPER_BYTES;
    const stat = await fs.promises.stat(mp3Path);

    if (stat.size === 0) {
        throw new Error("Audio file is empty (0 bytes).");
    }

    if (stat.size <= maxBytes) {
        return { chunkPaths: [mp3Path], offsetsSec: [0] };
    }

    const ffprobeFn = options.ffprobeFn || defaultFfprobe;
    const ffmpegFactory = options.ffmpegFactory || ffmpeg;
    const partDir = options.workDir || path.dirname(mp3Path);
    await fs.promises.mkdir(partDir, { recursive: true });

    const estimatedDurationSec = Math.max(1, stat.size / 8000); // 64 kbps CBR ≈ 8000 bytes/sec
    const totalDurationSec = await probeDurationSec(mp3Path, ffprobeFn, estimatedDurationSec);
    const bytesPerSec = stat.size / totalDurationSec;
    const targetChunkBytes = 0.8 * maxBytes;
    const segmentTime = Math.max(0.5, Number((targetChunkBytes / bytesPerSec).toFixed(2)));

    // Clean any pre-existing whisper_part_*.mp3 in partDir before segmenting
    const existingEntries = await fs.promises.readdir(partDir);
    await Promise.all(
        existingEntries
            .filter((name) => /^whisper_part_\d{3}\.mp3$/.test(name))
            .map((name) => fs.promises.unlink(path.join(partDir, name)).catch(() => {}))
    );

    const outputPattern = path.join(partDir, "whisper_part_%03d.mp3");

    await new Promise((resolve, reject) => {
        ffmpegFactory(mp3Path)
            .outputOptions([
                "-f",
                "segment",
                "-segment_time",
                String(segmentTime),
                "-c",
                "copy",
                "-reset_timestamps",
                "1",
            ])
            .output(outputPattern)
            .on("end", resolve)
            .on("error", async (err) => {
                try {
                    const afterEntries = await fs.promises.readdir(partDir);
                    await Promise.all(
                        afterEntries
                            .filter((name) => /^whisper_part_\d{3}\.mp3$/.test(name))
                            .map((name) => fs.promises.unlink(path.join(partDir, name)).catch(() => {}))
                    );
                } catch {
                    // ignore cleanup errors
                }
                reject(err);
            })
            .run();
    });

    const entries = await fs.promises.readdir(partDir);
    const partNames = entries.filter((name) => /^whisper_part_\d{3}\.mp3$/.test(name)).sort();
    if (partNames.length === 0) {
        throw new Error("Audio splitting produced no output parts.");
    }

    const chunkPaths = partNames.map((name) => path.join(partDir, name));
    const offsetsSec = [];
    let cumulativeSec = 0;

    for (let i = 0; i < chunkPaths.length; i++) {
        offsetsSec.push(Number(cumulativeSec.toFixed(3)));
        const partDuration = await probeDurationSec(chunkPaths[i], ffprobeFn, segmentTime);
        cumulativeSec += partDuration;
    }

    return { chunkPaths, offsetsSec };
};

export const formatCompactTimeline = (transcription, options = {}) => {
    const minPauseSec = options.minPauseSec ?? 1.2;
    const rawSegments = Array.isArray(transcription?.segments) ? transcription.segments : [];
    const segments = rawSegments.filter(
        (seg) => typeof seg?.text === "string" && seg.text.trim().length > 0
    );

    if (segments.length === 0) {
        const fallbackText = typeof transcription?.text === "string" ? transcription.text.trim() : "";
        return fallbackText ? `[00:00 - 00:00] ${fallbackText}` : "";
    }

    const lines = [];
    let prevEnd = 0;

    for (let i = 0; i < segments.length; i++) {
        const seg = segments[i];
        const start = Number(seg.start ?? 0);
        const end = Number(seg.end ?? start);
        const pauseSec = i === 0 ? 0 : Math.max(0, Number((start - prevEnd).toFixed(1)));

        if (pauseSec >= minPauseSec) {
            lines.push(`[unheard pause: ${pauseSec.toFixed(1)}s]`);
        }

        lines.push(`[${formatTimestamp(start)} - ${formatTimestamp(end)}] ${seg.text.trim()}`);
        prevEnd = end;
    }

    return lines.join("\n");
};

export const transcribeAudio = async (audioFilePath, deps = {}) => {
    let derivedChunks = [];

    try {
        try {
            await fs.promises.access(audioFilePath, fs.constants.R_OK);
        } catch {
            console.error("Audio File unavailable (does not exist)\n");
            return {
                transcribed: false,
                transcription: null,
                error: `Audio file unavailable (does not exist): ${audioFilePath}`,
            };
        }

        // === Dynamic Recruiter Name Extraction (before opening any file stream) ===
        let recruiterNames = [];
        try {
            const connectFn = deps.connectToDatabase || connectToDatabase;
            const getRecruitersFn = deps.getActiveRecruiters || getActiveRecruiters;
            const dbConnection = await connectFn();
            const rows = await getRecruitersFn(dbConnection);
            if (Array.isArray(rows)) {
                recruiterNames = rows
                    .map((r) => r?.name)
                    .filter((name) => typeof name === "string" && name.trim().length > 0);
            }
        } catch (dbErr) {
            console.warn("Non-fatal error fetching recruiter names for Whisper glossary:", dbErr.message);
        }

        const recruiterNamesString =
            recruiterNames.length > 0 ? recruiterNames.join(", ") : "Hajira Arfain, Ayesha, Roobi Naz";

        const groq = deps.groqClient || getGroqClient();

        // Split into <= maxBytes MP3 parts if needed
        const { chunkPaths, offsetsSec } = await splitAudioForWhisper(audioFilePath, {
            maxBytes: deps.maxBytes,
            workDir: deps.workDir,
            ffprobeFn: deps.ffprobeFn,
            ffmpegFactory: deps.ffmpegFactory,
        });
        derivedChunks = chunkPaths.filter((chunkPath) => chunkPath !== audioFilePath);

        const prompt = `Bizi Bees Outsourcing recruitment interview call. Company: Bizi Bees Outsourcing. Vocabulary: BPO, customer support, human resources, candidate, salary, notice period, shift, voice process. Recruiters: ${recruiterNamesString}.`;

        const mergedTexts = [];
        const mergedSegments = [];
        const mergedWords = [];

        for (let i = 0; i < chunkPaths.length; i++) {
            const chunkPath = chunkPaths[i];
            const offset = offsetsSec[i] ?? 0;
            const audioStream = fs.createReadStream(chunkPath);

            let chunkResult;
            try {
                chunkResult = await groq.audio.transcriptions.create({
                    file: audioStream,
                    model: "whisper-large-v3-turbo",
                    prompt,
                    response_format: "verbose_json",
                    timestamp_granularities: ["segment", "word"],
                });
            } finally {
                audioStream.destroy();
            }

            if (typeof chunkResult?.text === "string" && chunkResult.text.trim()) {
                mergedTexts.push(chunkResult.text.trim());
            }

            if (Array.isArray(chunkResult?.segments)) {
                for (const seg of chunkResult.segments) {
                    mergedSegments.push({
                        ...seg,
                        start: Number(((seg.start ?? 0) + offset).toFixed(3)),
                        end: Number(((seg.end ?? seg.start ?? 0) + offset).toFixed(3)),
                    });
                }
            }

            if (Array.isArray(chunkResult?.words)) {
                for (const word of chunkResult.words) {
                    mergedWords.push({
                        ...word,
                        start: Number(((word.start ?? 0) + offset).toFixed(3)),
                        end: Number(((word.end ?? word.start ?? 0) + offset).toFixed(3)),
                    });
                }
            }
        }

        console.log("Transcription successful");
        return {
            transcribed: true,
            transcription: {
                text: mergedTexts.join(" "),
                segments: mergedSegments,
                ...(mergedWords.length > 0 ? { words: mergedWords } : {}),
            },
        };
    } catch (error) {
        console.error("Transcription failed:", error.message);
        return {
            transcribed: false,
            transcription: null,
            error: error.message,
            status: error?.status,
            code: error?.code,
        };
    } finally {
        if (!deps?.workDir && derivedChunks.length > 0) {
            await Promise.all(
                derivedChunks.map((chunkPath) => fs.promises.unlink(chunkPath).catch(() => {}))
            );
        }
    }
};

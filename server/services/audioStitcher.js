import { randomUUID } from "crypto";
import ffmpeg from "fluent-ffmpeg";
import fs from "fs";
import os from "os";
import path from "path";

export const stitchAudioChunks = async (filepaths, options = {}) => {
    if (!Array.isArray(filepaths) || filepaths.length === 0) {
        throw new Error("No audio files provided to stitch.");
    }

    for (const filepath of filepaths) {
        if (typeof filepath !== "string" || !filepath.trim()) {
            throw new Error("Invalid audio chunk filepath provided.");
        }
        try {
            await fs.promises.access(filepath, fs.constants.R_OK);
        } catch {
            throw new Error(`Audio chunk file does not exist or is unreadable: ${filepath}`);
        }
    }

    const destDir = options.outputDir || os.tmpdir();
    await fs.promises.mkdir(destDir, { recursive: true });

    const outputFileName = options.outputFileName || `master_audio_${randomUUID()}.mp3`;
    const targetFilePath = path.join(destDir, outputFileName);
    const ffmpegFactory = options.ffmpegFactory || ffmpeg;

    console.log(`Stitching ${filepaths.length} audio chunks together...`);

    return new Promise((resolve, reject) => {
        const command = ffmpegFactory();
        filepaths.forEach((filepath) => command.input(filepath));

        command
            .on("error", async (error) => {
                console.error(`FFmpeg Error: ${error.message}.`);
                await fs.promises.unlink(targetFilePath).catch(() => {});
                reject(error);
            })
            .on("end", () => {
                console.log("Audio stitching complete.");
                resolve(targetFilePath);
            })
            .mergeToFile(targetFilePath, destDir);
    });
};

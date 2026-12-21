import axios from "axios";
import fs from "fs";
import net from "net";
import os from "os";
import path from "path";
import { Transform } from "stream";
import { pipeline } from "stream/promises";
import { viewToDownloadDriveLink } from "./googleFileURLService.js";

function expandIpv6ToGroups(rawIp) {
    const zoneIndex = rawIp.indexOf("%");
    const ip = zoneIndex !== -1 ? rawIp.slice(0, zoneIndex) : rawIp;
    const parts = ip.split("::");
    if (parts.length > 2) return null;

    const parseSide = (side) => {
        if (!side) return [];
        const tokens = side.split(":");
        const groups = [];
        for (let i = 0; i < tokens.length; i++) {
            const token = tokens[i];
            if (token.includes(".")) {
                // Embedded IPv4 tail (e.g. ::ffff:127.0.0.1)
                if (i !== tokens.length - 1) return null;
                const octets = token.split(".").map((n) => Number(n));
                if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
                    return null;
                }
                groups.push((octets[0] << 8) | octets[1]);
                groups.push((octets[2] << 8) | octets[3]);
            } else {
                if (!/^[0-9a-fA-F]{1,4}$/.test(token)) return null;
                groups.push(parseInt(token, 16));
            }
        }
        return groups;
    };

    const left = parseSide(parts[0]);
    if (!left) return null;

    if (parts.length === 1) {
        return left.length === 8 ? left : null;
    }

    const right = parseSide(parts[1]);
    if (!right) return null;

    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;

    return [...left, ...new Array(missing).fill(0), ...right];
}

function isPrivateIpv4Octets(octets) {
    const [a, b] = octets;
    if (a === 0) return true; // 0.0.0.0/8 (unspecified)
    if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
    if (a === 127) return true; // 127.0.0.0/8 (loopback)
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local)
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
    if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
    return false;
}

function isPrivateOrReservedIp(ip) {
    if (net.isIPv4(ip)) {
        const octets = ip.split(".").map((n) => Number(n));
        return isPrivateIpv4Octets(octets);
    }

    if (net.isIPv6(ip)) {
        const groups = expandIpv6ToGroups(ip);
        if (!groups) return true;

        // Unspecified (::)
        if (groups.every((g) => g === 0)) return true;

        // Loopback (::1)
        if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return true;

        // Unique Local Address (fc00::/7)
        if ((groups[0] & 0xfe00) === 0xfc00) return true;

        // Link-local (fe80::/10)
        if ((groups[0] & 0xffc0) === 0xfe80) return true;

        // IPv4-mapped IPv6 (::ffff:0:0/96)
        if (
            groups[0] === 0 &&
            groups[1] === 0 &&
            groups[2] === 0 &&
            groups[3] === 0 &&
            groups[4] === 0 &&
            groups[5] === 0xffff
        ) {
            const octets = [
                (groups[6] >> 8) & 0xff,
                groups[6] & 0xff,
                (groups[7] >> 8) & 0xff,
                groups[7] & 0xff,
            ];
            return isPrivateIpv4Octets(octets);
        }
    }

    return false;
}

export function validateRemoteUrl(rawUrl, options = {}) {
    if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
        throw new Error("Invalid URL: expected a non-empty string.");
    }

    let parsed;
    try {
        parsed = new URL(rawUrl.trim());
    } catch {
        throw new Error(`Invalid URL: ${rawUrl}`);
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error(`Blocked URL protocol "${parsed.protocol}": only http: and https: are allowed.`);
    }

    if (options.allowPrivate === true) {
        return parsed;
    }

    let hostname = parsed.hostname.toLowerCase().replace(/\.+$/, "");
    if (hostname.startsWith("[") && hostname.endsWith("]")) {
        hostname = hostname.slice(1, -1);
    }

    if (!hostname || hostname === "localhost" || hostname.endsWith(".localhost")) {
        throw new Error(`Blocked private/loopback host: ${parsed.hostname}`);
    }

    if (net.isIP(hostname) && isPrivateOrReservedIp(hostname)) {
        throw new Error(`Blocked private/reserved IP address: ${parsed.hostname}`);
    }

    return parsed;
}

function getHeaderCaseInsensitive(headers, headerName) {
    if (!headers || typeof headers !== "object") return undefined;
    const target = headerName.toLowerCase();
    for (const [key, value] of Object.entries(headers)) {
        if (key.toLowerCase() === target) {
            return Array.isArray(value) ? value.join(", ") : String(value);
        }
    }
    return undefined;
}

function buildRedirectValidator(allowPrivate) {
    return (redirectOptions) => {
        const redirectTarget =
            redirectOptions?.href ||
            `${redirectOptions?.protocol || "https:"}//${redirectOptions?.hostname || redirectOptions?.host || ""}${redirectOptions?.path || "/"}`;
        validateRemoteUrl(redirectTarget, { allowPrivate });
    };
}

async function performGet(axiosClient, url, config) {
    if (typeof axiosClient?.get === "function") {
        return axiosClient.get(url, config);
    }
    if (typeof axiosClient === "function") {
        return axiosClient({ method: "GET", url, ...config });
    }
    throw new Error("Invalid axiosClient provided to audioFetcher.");
}

/* @param apiURL - company URL for the recordings API */
export const fetchAndDownloadAudioChunks = async (apiURL, options = {}) => {
    const {
        workDir,
        axiosClient = axios,
        urlConverter = viewToDownloadDriveLink,
        allowPrivateUrls = false,
    } = options;

    validateRemoteUrl(apiURL, { allowPrivate: allowPrivateUrls });
    const beforeRedirect = buildRedirectValidator(allowPrivateUrls);

    let ownedWorkDir = null;
    const createdFiles = new Set();

    try {
        // 1. Fetch API metadata and verify expected structure
        const response = await performGet(axiosClient, apiURL, {
            timeout: 10000,
            beforeRedirect,
        });
        const data = response?.data;

        if (
            !data ||
            !data.success ||
            !Array.isArray(data.data) ||
            !data.data[0] ||
            !Array.isArray(data.data[0].chunks) ||
            data.data[0].chunks.length === 0
        ) {
            throw new Error(
                "Invalid API response structure - [audio clips unavailable / response empty / unknown response format]"
            );
        }

        const audioChunks = data.data[0].chunks;

        // 2. Resolve isolated working directory
        let targetDir = workDir;
        if (targetDir) {
            await fs.promises.mkdir(targetDir, { recursive: true });
        } else {
            ownedWorkDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "shadowqa-fetch-"));
            targetDir = ownedWorkDir;
        }

        console.log(`Downloading ${audioChunks.length} audio chunks in parallel....\n`);

        // 3. Download all chunks concurrently with stream validation and cleanup
        const downloadResults = await Promise.allSettled(
            audioChunks.map(async (audioChunk, index) => {
                if (!audioChunk || typeof audioChunk.url !== "string" || !audioChunk.url.trim()) {
                    throw new Error(`Chunk ${index} is missing a valid url.`);
                }

                const convertedUrl = urlConverter(audioChunk.url);
                validateRemoteUrl(convertedUrl, { allowPrivate: allowPrivateUrls });

                const fileName = path.join(targetDir, `chunk_${index}.mp3`);
                const fileResponse = await performGet(axiosClient, convertedUrl, {
                    responseType: "stream",
                    timeout: 20000,
                    beforeRedirect,
                });

                const status = fileResponse?.status;
                if (typeof status === "number" && (status < 200 || status >= 300)) {
                    fileResponse?.data?.destroy?.();
                    throw new Error(`Chunk ${index} failed with HTTP status ${status}.`);
                }

                const contentType = getHeaderCaseInsensitive(fileResponse?.headers, "content-type") || "";
                const lowerCt = contentType.toLowerCase();
                if (lowerCt.includes("text/html") || lowerCt.includes("application/xhtml+xml")) {
                    fileResponse?.data?.destroy?.();
                    throw new Error(
                        `Chunk ${index} returned HTML content-type (${contentType}) instead of audio (possible Google Drive interstitial).`
                    );
                }

                if (!fileResponse?.data || typeof fileResponse.data.pipe !== "function") {
                    throw new Error(`Chunk ${index} response did not provide a readable stream.`);
                }

                let totalBytes = 0;
                let headerChecked = false;
                let headBytes = Buffer.alloc(0);

                const inspector = new Transform({
                    transform(chunk, encoding, callback) {
                        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding);
                        totalBytes += buf.length;

                        if (!headerChecked && buf.length > 0) {
                            headBytes = Buffer.concat([headBytes, buf.subarray(0, 256 - headBytes.length)]);
                            const trimmed = headBytes.toString("utf8").trimStart().toLowerCase();
                            if (trimmed.startsWith("<!doctype") || trimmed.startsWith("<html")) {
                                const htmlErr = new Error(
                                    `Chunk ${index} returned HTML interstitial bytes instead of audio.`
                                );
                                fileResponse.data?.destroy?.(htmlErr);
                                return callback(htmlErr);
                            }
                            if (headBytes.length >= 16 || (trimmed.length >= 9 && !trimmed.startsWith("<"))) {
                                headerChecked = true;
                            }
                        }

                        callback(null, buf);
                    },
                    flush(callback) {
                        if (!headerChecked && headBytes.length > 0) {
                            const trimmed = headBytes.toString("utf8").trimStart().toLowerCase();
                            if (trimmed.startsWith("<!doctype") || trimmed.startsWith("<html")) {
                                return callback(
                                    new Error(`Chunk ${index} returned HTML interstitial bytes instead of audio.`)
                                );
                            }
                        }
                        if (totalBytes === 0) {
                            return callback(new Error(`Chunk ${index} downloaded 0 bytes.`));
                        }
                        callback();
                    },
                });

                createdFiles.add(fileName);
                const fileWriter = fs.createWriteStream(fileName);

                try {
                    await pipeline(fileResponse.data, inspector, fileWriter);
                    return fileName;
                } catch (streamError) {
                    fileResponse.data?.destroy?.();
                    fileWriter.destroy();
                    await fs.promises.unlink(fileName).catch(() => {});
                    throw streamError;
                }
            })
        );

        const failed = downloadResults.find((r) => r.status === "rejected");
        if (failed) {
            await Promise.all(
                Array.from(createdFiles).map((filePath) => fs.promises.unlink(filePath).catch(() => {}))
            );
            if (ownedWorkDir) {
                await fs.promises.rm(ownedWorkDir, { recursive: true, force: true }).catch(() => {});
            }
            throw failed.reason;
        }

        console.log("All chunks downloaded successfully.");
        return downloadResults.map((r) => r.value);
    } catch (error) {
        if (ownedWorkDir) {
            await fs.promises.rm(ownedWorkDir, { recursive: true, force: true }).catch(() => {});
        }
        console.error("Failed to fetch and download chunks:", error.message);
        throw error;
    }
};

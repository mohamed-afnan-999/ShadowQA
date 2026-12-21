export const viewToDownloadDriveLink = (fileUrl) => {
    if (typeof fileUrl !== "string" || fileUrl.trim().length === 0) {
        throw new Error("Invalid file URL: expected a non-empty string.");
    }

    // 1. Clean the URL (remove accidental markdown brackets, quotes, or hidden spaces)
    const cleanedUrl = fileUrl.replace(/[<>[\]()\"']/g, "").trim();
    if (!cleanedUrl) {
        throw new Error("Invalid file URL: URL is empty after sanitization.");
    }

    let parsedUrl;
    try {
        parsedUrl = new URL(cleanedUrl);
    } catch {
        throw new Error(`Malformed file URL: ${cleanedUrl}`);
    }

    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
        throw new Error(`Unsupported URL protocol: ${parsedUrl.protocol}`);
    }

    // 2. Automatically convert Google Drive 'view' links to direct 'download' links
    const driveRegex = /\/file\/d\/([a-zA-Z0-9_-]+)/;
    const match = parsedUrl.pathname.match(driveRegex);
    if (match && match[1] && parsedUrl.hostname.toLowerCase().endsWith("drive.google.com")) {
        const fileId = match[1];
        return `https://drive.google.com/uc?export=download&id=${fileId}`;
    }

    return parsedUrl.toString();
};

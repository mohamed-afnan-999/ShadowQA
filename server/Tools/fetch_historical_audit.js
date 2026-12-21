import { z } from "zod";
import { connectToDatabase } from "../services/dbService.js";

const DATE_FORMAT_REGEX = /^\d{4}-\d{2}-\d{2}(T.*)?$/;

const fetchHistoricalAuditSchema = {
    recruiterName: z.string().trim().min(1).describe("The full name of the recruiter to look up in the database."),
    startDate: z.string().optional().describe("Optional start date to filter records from (Format: YYYY-MM-DD)."),
    endDate: z.string().optional().describe("Optional end date to filter records until (Format: YYYY-MM-DD)."),
    limit: z.number().int().min(1).max(100).optional().describe("Optional maximum number of records to return (default 25, max 100).")
};

const fetchHistoricalAuditInputValidator = z.object(fetchHistoricalAuditSchema);

function escapeRegex(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseValidatedDate(dateStr, fieldName) {
    if (typeof dateStr !== 'string' || !DATE_FORMAT_REGEX.test(dateStr)) {
        throw new Error(`Invalid ${fieldName}: expected YYYY-MM-DD or ISO date string, received '${dateStr}'.`);
    }

    const parsed = new Date(dateStr);
    if (Number.isNaN(parsed.getTime())) {
        throw new Error(`Invalid ${fieldName}: '${dateStr}' is not a valid calendar date.`);
    }

    if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr) && parsed.toISOString().slice(0, 10) !== dateStr) {
        throw new Error(`Invalid ${fieldName}: '${dateStr}' is not a valid calendar date.`);
    }

    return parsed;
}

export function createFetchHistoricalAuditTool(deps = {}) {
    return {
        name: "fetch_historical_audit",
        description: "Retrieves past QA audit scores and compliance records for a specific recruiter to identify historical performance trends, optionally filtered by a date range.",
        schema: fetchHistoricalAuditSchema,
        handler: async (args, context = {}) => {
            let requestedRecruiter = 'unknown';

            try {
                const parsed = fetchHistoricalAuditInputValidator.safeParse(args);
                if (!parsed.success) {
                    const details = parsed.error.issues.map(issue => issue.message).join('; ');
                    return {
                        isError: true,
                        content: [
                            {
                                type: 'text',
                                text: `Invalid arguments for fetch_historical_audit: ${details}`
                            }
                        ]
                    };
                }

                const { recruiterName, startDate, endDate, limit } = parsed.data;
                requestedRecruiter = recruiterName;

                let startObj = null;
                let endObj = null;

                if (startDate !== undefined) {
                    startObj = parseValidatedDate(startDate, 'startDate');
                }
                if (endDate !== undefined) {
                    endObj = parseValidatedDate(endDate, 'endDate');
                    endObj.setUTCHours(23, 59, 59, 999);
                }

                if (startObj && endObj && startObj > endObj) {
                    return {
                        isError: true,
                        content: [
                            {
                                type: 'text',
                                text: `Invalid date range: startDate (${startDate}) must be on or before endDate (${endDate}).`
                            }
                        ]
                    };
                }

                const dbConnection = context?.db
                    || deps.db
                    || await (deps.connectToDatabase || connectToDatabase)();

                const collection = dbConnection.collection('historical_audits');
                const escapedName = escapeRegex(recruiterName);

                const query = {
                    recruiter: { $regex: new RegExp(`^${escapedName}$`, 'i') }
                };

                if (startObj || endObj) {
                    query.audit_date = {};
                    if (startObj) {
                        query.audit_date.$gte = startObj;
                    }
                    if (endObj) {
                        query.audit_date.$lte = endObj;
                    }
                }

                const effectiveLimit = limit ?? 25;
                const historicalAudits = await collection
                    .find(query, { projection: { transcript: 0 } })
                    .sort({ audit_date: -1 })
                    .limit(effectiveLimit)
                    .toArray();

                if (historicalAudits.length === 0) {
                    return {
                        isError: false,
                        content: [
                            {
                                type: 'text',
                                text: `No historical records found for the specified recruiter ${recruiterName}.`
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
                                recordCount: historicalAudits.length,
                                filtersApplied: { startDate, endDate, limit: effectiveLimit },
                                rawData: historicalAudits
                            })
                        }
                    ]
                };
            } catch (error) {
                console.error(`Failed to retrieve past audit data for recruiter ${requestedRecruiter}: ${error.message}`);
                return {
                    isError: true,
                    content: [
                        {
                            type: 'text',
                            text: `Failed to fetch records for recruiter '${requestedRecruiter}' due to the error --> ${error.message}.`
                        }
                    ]
                };
            }
        }
    };
}

export const fetchHistoricalAuditTool = createFetchHistoricalAuditTool();

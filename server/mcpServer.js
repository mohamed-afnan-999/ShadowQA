import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createRunFullAudioAuditTool } from "./Tools/run_full_audio_audit.js";
import { createFetchHistoricalAuditTool } from "./Tools/fetch_historical_audit.js";

export function createMcpServer(deps = {}) {
    const server = new McpServer({
        name: "qa-auditor-server",
        version: "1.0.0"
    });

    const auditTool = deps.runFullAudioAuditTool
        || deps.toolHandlers?.run_full_audio_audit
        || createRunFullAudioAuditTool(deps.auditToolDeps || deps);

    const historyTool = deps.fetchHistoricalAuditTool
        || deps.toolHandlers?.fetch_historical_audit
        || createFetchHistoricalAuditTool(deps.historyToolDeps || deps);

    server.tool(
        auditTool.name,
        auditTool.description,
        auditTool.schema,
        auditTool.handler
    );

    server.tool(
        historyTool.name,
        historyTool.description,
        historyTool.schema,
        historyTool.handler
    );

    return server;
}

export const mcpServer = createMcpServer();

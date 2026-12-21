// This service is used to broadcast status messages in real-time to the frontend like a (radio-tower)

import { EventEmitter } from 'events';

export const pipelineProgress = new EventEmitter();
pipelineProgress.setMaxListeners(50);

export function emitPipelineProgress(statusText, runId) {
    if (runId) {
        pipelineProgress.emit(`status:${runId}`, statusText);
        return;
    }
    pipelineProgress.emit('status', statusText);
}

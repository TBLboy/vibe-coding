import { realpath } from 'node:fs/promises';
import { TeamClient, TeamError, object } from "./client.js";
import { loadDeviceBinding, loadKey, saveDeviceBinding, saveKey, stateDir, validateDeviceBinding, migrateLegacyState, withStateLock, workspaceStateDir } from "./device-state.js";
async function dirOf(root, env = process.env) { return stateDir(await realpath(root), env); }
export async function loadBinding(root, env = process.env) {
    return loadDeviceBinding(await dirOf(root, env));
}
export async function loadCredentials(root, env = process.env) {
    const dir = await dirOf(root, env), binding = await loadDeviceBinding(dir), key = await loadKey(dir);
    if (!binding || !key)
        throw new TeamError('credentials_missing');
    return { ...binding, key };
}
/** Bind a project root to a workspace by Key. Never rebinds silently; the Key is stored only in the device-private directory. */
export async function connectWorkspace(root, input, signal) {
    const dir = await dirOf(root);
    return withStateLock(dir, async () => {
        const url = validateDeviceBinding({ workspaceId: 'pending', workspaceType: 'pending', serverUrl: input.serverUrl }).serverUrl;
        if (!/^[A-Za-z0-9_-]{32}$/u.test(input.key))
            throw new TeamError('invalid_credentials');
        const result = await new TeamClient(url, input.key).request('/connect', 'POST', {}, {}, Date.now() + 5000, signal);
        const ws = object(result.workspace);
        const next = validateDeviceBinding({ workspaceId: ws.id, workspaceType: ws.type, serverUrl: url });
        const existing = await loadDeviceBinding(dir);
        if (existing && workspaceStateDir(dir, existing) !== workspaceStateDir(dir, next))
            return { status: 'bound_to_other', workspaceId: existing.workspaceId, workspaceType: existing.workspaceType };
        await migrateLegacyState(dir, existing);
        await saveKey(dir, input.key);
        await saveDeviceBinding(dir, next);
        return { status: existing ? 'already_connected' : 'connected', workspaceId: next.workspaceId, workspaceName: String(ws.name ?? ''), workspaceType: next.workspaceType };
    });
}

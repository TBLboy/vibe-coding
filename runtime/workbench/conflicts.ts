import { createHash, randomUUID } from 'node:crypto';
import { chmod, copyFile, link, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

/** Device-local conflict store. Lives next to the other private state, never inside the project and never uploaded. */
export type ConflictKind = 'both_modified' | 'remote_deleted_local_modified' | 'local_deleted_remote_modified';
export type ConflictFileKind = 'document' | 'asset';
export interface Conflict {
  path: string;
  kind: ConflictKind;
  fileKind?: ConflictFileKind;
  local: string | null;
  remote: string | null;
  localRecovery?: string | null;
  remoteRecovery?: string | null;
  localHash?: string | null;
  localSize?: number | null;
  remoteHash?: string | null;
  remoteSize?: number | null;
  baseVersion: number;
  remoteVersion: number;
  createdAt: string;
}

const idOf = (path: string): string => createHash('sha256').update(path).digest('hex').slice(0, 16);
const dirOf = (state: string): string => join(state, 'conflicts');
const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException)?.code === 'ENOENT';

async function writeConflict(state: string, conflict: Conflict): Promise<void> {
  const dir = dirOf(state), tmp = join(dir, '.tmp-' + randomUUID());
  await mkdir(dir, { recursive: true, mode: 0o700 });
  try {
    await writeFile(tmp, JSON.stringify(conflict), { flag: 'wx', mode: 0o600, flush: true });
    await rename(tmp, join(dir, idOf(conflict.path) + '.json'));
  } finally { await rm(tmp, { force: true }); }
}

export async function getConflict(state: string, path: string): Promise<Conflict | null> {
  try { return JSON.parse(await readFile(join(dirOf(state), idOf(path) + '.json'), 'utf8')) as Conflict; }
  catch (error) { if (missing(error)) return null; throw error; }
}

/** One unresolved conflict per path: the earliest local content is kept, only the cloud side is refreshed. */
export async function recordConflict(state: string, input: Omit<Conflict, 'createdAt'>, now: Date = new Date()): Promise<Conflict> {
  const existing = await getConflict(state, input.path);
  if (existing && existing.local !== input.local) await preserveRecovery(state,input.path,input.local,{baseVersion:input.baseVersion,remoteVersion:input.remoteVersion});
  const next: Conflict = existing
    ? { ...existing, remote: input.remote, remoteVersion: input.remoteVersion }
    : { ...input, createdAt: now.toISOString() };
  await writeConflict(state, next);
  return next;
}

export interface AssetConflictInput {
  path: string;
  kind: ConflictKind;
  localFile: string | null;
  localHash: string | null;
  localSize: number | null;
  remoteHash: string | null;
  remoteSize: number | null;
  baseVersion: number;
  remoteVersion: number;
}
export type AssetResolution = 'keep_remote' | 'keep_local' | 'accept_delete';
export type AssetResolutionAction = 'download_asset' | 'delete_local' | 'upload_recovery' | 'delete_remote';

/** Binary recovery is content-addressed and immutable; the JSON record only references it. */
async function preserveAssetRecovery(state: string, file: string, hash: string, size: number): Promise<string> {
  const dir = join(state, 'recoveries', 'assets'), target = join(dir, hash), relative = `recoveries/assets/${hash}`, tmp = join(dir, '.tmp-' + randomUUID());
  await mkdir(dir, { recursive: true, mode: 0o700 });
  try {
    try {
      const info = await lstat(target);
      if (!info.isFile() || info.size !== size) throw new Error('recovery collision');
      return relative;
    } catch (error) { if (!missing(error)) throw error; }
    await copyFile(file, tmp);
    await chmod(tmp, 0o600);
    if ((await lstat(tmp)).size !== size) throw new Error('local_changed');
    try { await link(tmp, target); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const info = await lstat(target);
      if (!info.isFile() || info.size !== size) throw new Error('recovery collision');
    }
    return relative;
  } finally { await rm(tmp, { force: true }); }
}

/** One conflict per path: keep the earliest local bytes, refresh the remote side. */
export async function recordAssetConflict(state: string, input: AssetConflictInput, now: Date = new Date()): Promise<Conflict> {
  const existing = await getConflict(state, input.path);
  if (existing) {
    const next: Conflict = {
      ...existing,
      kind: input.kind,
      fileKind: 'asset',
      local: null,
      remote: null,
      localHash: existing.fileKind === 'asset' ? existing.localHash ?? null : input.localHash,
      localSize: existing.fileKind === 'asset' ? existing.localSize ?? null : input.localSize,
      remoteHash: input.remoteHash,
      remoteSize: input.remoteSize,
      remoteVersion: input.remoteVersion,
    };
    await writeConflict(state, next);
    return next;
  }
  const localRecovery = input.localFile === null || input.localHash === null || input.localSize === null
    ? null
    : await preserveAssetRecovery(state, input.localFile, input.localHash, input.localSize);
  const next: Conflict = {
    path: input.path,
    kind: input.kind,
    fileKind: 'asset',
    local: null,
    remote: null,
    localRecovery,
    remoteRecovery: null,
    localHash: input.localHash,
    localSize: input.localSize,
    remoteHash: input.remoteHash,
    remoteSize: input.remoteSize,
    baseVersion: input.baseVersion,
    remoteVersion: input.remoteVersion,
    createdAt: now.toISOString(),
  };
  await writeConflict(state, next);
  return next;
}

export function assetRecoveryFile(state: string, conflict: Conflict): string | null {
  if (!conflict.localRecovery) return null;
  const root = resolve(state), file = resolve(root, conflict.localRecovery);
  if (!file.startsWith(root + sep)) throw new Error('invalid recovery path');
  return file;
}

export function resolveAssetConflict(conflict: Conflict, resolution: string): AssetResolutionAction {
  if (conflict.fileKind !== 'asset') throw new Error('invalid_resolution');
  if (conflict.kind === 'both_modified') {
    if (resolution === 'keep_remote') return 'download_asset';
    if (resolution === 'keep_local') return 'upload_recovery';
  } else if (conflict.kind === 'remote_deleted_local_modified') {
    if (resolution === 'keep_local') return 'upload_recovery';
    if (resolution === 'accept_delete') return 'delete_local';
  } else {
    if (resolution === 'keep_remote') return 'download_asset';
    if (resolution === 'keep_local') return 'delete_remote';
  }
  throw new Error('invalid_resolution');
}

export async function listConflicts(state: string): Promise<Conflict[]> {
  let names: string[];
  try { names = await readdir(dirOf(state)); } catch (error) { if (missing(error)) return []; throw error; }
  const out: Conflict[] = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    out.push(JSON.parse(await readFile(join(dirOf(state), name), 'utf8')) as Conflict);
  }
  return out.sort((a, b) => (a.createdAt === b.createdAt ? (a.path < b.path ? -1 : 1) : a.createdAt < b.createdAt ? -1 : 1));
}

export async function clearConflict(state: string, path: string): Promise<void> {
  await rm(join(dirOf(state), idOf(path) + '.json'), { force: true });
}

/** Private recovery; publish a complete, flushed file, deduplicate by path + content/deletion. */
export async function preserveRecovery(state:string,path:string,local:string|null,versions?:{baseVersion:number;remoteVersion:number}):Promise<void>{
  const identity=JSON.stringify({path,local});
  const hash=local===null?null:createHash('sha256').update(local).digest('hex');
  const body=JSON.stringify({path,local,hash,...versions,createdAt:new Date().toISOString()});
  const dir=join(state,'recoveries'), name=createHash('sha256').update(identity).digest('hex')+'.json';
  await mkdir(dir,{recursive:true,mode:0o700});
  const target=join(dir,name),tmp=join(dir,'.tmp-'+randomUUID());
  try{
    await writeFile(tmp,body,{flag:'wx',mode:0o600,flush:true});
    try{await link(tmp,target);}catch(e){
      if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;
      const prior=JSON.parse(await readFile(target,'utf8'));
      if(prior.path!==path||prior.local!==local||prior.hash!==hash)throw new Error('recovery collision');
    }
  }finally{await rm(tmp,{force:true});}
}

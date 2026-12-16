// Per-machine executor settings and path rules. Logical roots (`MODELS:/Anima`) hide drive letters that differ
// between machines. The protected list guards against accidents only: a shell command can still reach any file
// this Windows account can read, so it is not a security boundary.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { dirname, isAbsolute, join, parse, resolve, sep } from 'node:path';

export interface ExecutorConfig {
  machine_id: string;
  roots: Record<string, { path: string }>;
  /** Programs `run`/`job_start` may launch with runtime "exe" without a confirmation: full paths or file names. */
  allowed_executables: string[];
  /** Extra protected folders, added to the built-in list. */
  protected: string[];
  /** Ask on this computer before every command, not only for programs outside the allowlist. */
  confirm_run: boolean;
}

export class ExecutorError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

const ROOT_NAME = /^[A-Z][A-Z0-9_]{1,31}$/;
const ROOT_PATH = /^([A-Za-z][A-Za-z0-9_]{1,31}):[\\/](.*)$/s;

export const executorDir = (dataDir: string) => join(dataDir, 'executor');

export function loadConfig(dataDir: string): ExecutorConfig {
  const file = join(executorDir(dataDir), 'config.json');
  const defaults: ExecutorConfig = { machine_id: hostname(), roots: {}, allowed_executables: [], protected: [], confirm_run: false };
  if (!existsSync(file)) {
    mkdirSync(dirname(file), { recursive: true });
    // The console starts several commands at once on first use; the loser of that race uses the same defaults.
    try { writeFileSync(file, JSON.stringify(defaults, null, 2), { flag: 'wx' }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    return defaults;
  }
  const text = readFileSync(file, 'utf8');
  if (!text.trim()) return defaults; // Another process has just created the file and not written it yet.
  let raw: Partial<ExecutorConfig>;
  try { raw = JSON.parse(text); }
  catch { throw new ExecutorError('CONFIG_INVALID', `${file} is not valid JSON. Fix or delete it.`); }
  const roots: ExecutorConfig['roots'] = {};
  for (const [name, value] of Object.entries(raw.roots ?? {})) {
    const key = name.toUpperCase();
    if (!ROOT_NAME.test(key) || typeof value?.path !== 'string' || !isAbsolute(value.path))
      throw new ExecutorError('CONFIG_INVALID', `Root "${name}" needs a 2-32 character name and an absolute path.`);
    roots[key] = { path: resolve(value.path) };
  }
  const strings = (value: unknown) => Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  return {
    machine_id: typeof raw.machine_id === 'string' && raw.machine_id.trim() ? raw.machine_id.trim() : defaults.machine_id,
    roots, allowed_executables: strings(raw.allowed_executables), protected: strings(raw.protected),
    confirm_run: raw.confirm_run === true,
  };
}

/** Follow links and junctions as far as the path exists, so an alias cannot hide a protected target. */
function canonical(path: string): string {
  let current = resolve(path);
  const tail: string[] = [];
  for (;;) {
    try { return [realpathSync.native(current), ...tail.reverse()].join(sep).toLowerCase(); }
    catch {
      const parent = dirname(current);
      if (parent === current) return resolve(path).toLowerCase();
      tail.push(parse(current).base);
      current = parent;
    }
  }
}

export class Paths {
  private readonly guarded: string[];
  private readonly profileRoots: string[];
  constructor(readonly config: ExecutorConfig, dataDir: string, env: NodeJS.ProcessEnv = process.env, home = homedir()) {
    const roaming = env.APPDATA ?? join(home, 'AppData', 'Roaming'), local = env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');
    const fixed = [
      join(home, '.ssh'), join(home, '.aws'), join(home, '.gnupg'), join(home, '.azure'), join(home, '.kube'), join(home, '.docker'),
      join(home, '.claude'), join(home, '.claude.json'), join(home, '.codex'), join(home, '.config', 'gcloud'), join(home, '.git-credentials'),
      join(roaming, 'Microsoft', 'Credentials'), join(roaming, 'Microsoft', 'Protect'), join(roaming, 'Microsoft', 'Crypto'),
      join(local, 'Microsoft', 'Credentials'), join(local, 'Microsoft', 'Vault'),
      join(local, 'Google', 'Chrome', 'User Data'), join(local, 'Microsoft', 'Edge', 'User Data'),
      join(local, 'BraveSoftware'), join(roaming, 'Mozilla', 'Firefox'), join(roaming, 'Opera Software'),
      dataDir, ...config.protected,
    ];
    this.guarded = fixed.map(canonical);
    this.profileRoots = [roaming, local].map(canonical);
  }

  /** `NAME:/sub/path` through this machine's roots, or an absolute path. Never returns a path outside its root. */
  resolve(input: string): string {
    const text = input.trim();
    if (!text || text.includes('\0')) throw new ExecutorError('INVALID_PATH', 'Path is empty or malformed.');
    const logical = ROOT_PATH.exec(text);
    if (logical) {
      const name = logical[1].toUpperCase(), root = this.config.roots[name];
      if (!root) throw new ExecutorError('UNKNOWN_ROOT', `No root named ${name} on ${this.config.machine_id}. Call roots_list.`);
      const target = resolve(root.path, logical[2]);
      if (target !== root.path && !target.toLowerCase().startsWith(root.path.toLowerCase().replace(/[\\/]$/, '') + sep))
        throw new ExecutorError('PATH_ESCAPES_ROOT', `${text} leaves the ${name} root.`);
      return target;
    }
    if (!isAbsolute(text)) throw new ExecutorError('INVALID_PATH', 'Use NAME:/sub/path or an absolute Windows path.');
    return resolve(text);
  }

  isProtected(path: string): boolean {
    const real = canonical(path);
    const within = (base: string) => real === base || real.startsWith(base + sep);
    if (this.guarded.some(within)) return true;
    // AI client data folders are named differently per channel and version.
    // Store apps keep theirs one level down, in Packages\<name>_<publisher>.
    const client = /^(claude|anthropic|chatgpt|openai|codex)/;
    return this.profileRoots.some(base => {
      if (!real.startsWith(base + sep)) return false;
      const [first, second = ''] = real.slice(base.length + 1).split(sep);
      return client.test(first) || (first === 'packages' && client.test(second));
    });
  }

  /** Resolve and refuse protected locations. */
  open(input: string): string {
    const path = this.resolve(input);
    if (this.isProtected(path)) throw new ExecutorError('PROTECTED_PATH', `${path} is a protected location.`);
    return path;
  }

  /** Best effort only: catches a protected folder named literally in a command line. */
  mentionsProtected(text: string): boolean {
    const flat = text.toLowerCase().replaceAll('/', '\\');
    return this.guarded.some(path => flat.includes(path)) || /[\\]\.(ssh|aws|gnupg)([\\"'\s]|$)/.test(flat);
  }
}

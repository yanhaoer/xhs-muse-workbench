import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Support both tsx src execution (server/src) and compiled execution (server/dist/server/src)
export const WORKBENCH_ROOT = __dirname.includes(`${path.sep}dist${path.sep}`)
  ? path.resolve(__dirname, '..', '..', '..', '..')
  : path.resolve(__dirname, '..', '..');

dotenv.config({ path: path.join(WORKBENCH_ROOT, '.env') });

export const DATA_DIR = path.join(WORKBENCH_ROOT, 'data');
export const SERVER_CONFIG_DIR = path.join(WORKBENCH_ROOT, 'server', 'config');
export const CLIENT_DIST_DIR = path.join(WORKBENCH_ROOT, 'client', 'dist');

export const DEFAULT_MUSE_ARTIFACT_URL = (
  process.env.MUSE_ARTIFACT_URL || 'https://muse.ai/library/artifacts/your-artifact-slug'
).trim();

export const config = {
  host: '127.0.0.1',
  port: Number(process.env.PORT || 3180),
  clientPort: Number(process.env.CLIENT_PORT || 5174),
  dataDir: DATA_DIR,
  browserProfileDir: path.join(DATA_DIR, 'browser-profile'),
  browserExecutablePath: (process.env.BROWSER_EXECUTABLE_PATH || '').trim(),
  antigravityLsAddress: (process.env.ANTIGRAVITY_LS_ADDRESS || '').trim(),
  antigravityCsrfToken: (process.env.ANTIGRAVITY_CSRF_TOKEN || '').trim(),
  antigravityProjectId: (process.env.ANTIGRAVITY_PROJECT_ID || '').trim(),
  geminiApiKey: (process.env.GEMINI_API_KEY || '').trim(),
  geminiModel: (process.env.GEMINI_MODEL || 'gemini-2.5-flash').trim(),
};

export function isLoopbackAddress(ip: string | undefined): boolean {
  if (!ip) return false;
  const normalized = ip.replace(/^::ffff:/, '').trim();
  return normalized === '127.0.0.1' || normalized === '::1' || normalized === 'localhost';
}

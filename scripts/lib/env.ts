import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

export type StringMap = Record<string, string>;

/**
 * Read the small dotenv subset used by `.env.local` and Wrangler `.dev.vars`.
 * Values are never logged by this module; callers should treat the returned
 * object as secret-bearing when it contains Worker configuration.
 */
export function parseEnvText(source: string): StringMap {
  const values: StringMap = {};
  for (const rawLine of source.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const separator = line.indexOf('=');
    if (separator < 1) continue;

    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if (!key) continue;

    if (value.startsWith('"') && value.endsWith('"')) {
      try {
        value = JSON.parse(value) as string;
      } catch {
        value = value.slice(1, -1);
      }
    } else if (value.startsWith("'") && value.endsWith("'")) {
      value = value.slice(1, -1).replace(/\\n/gu, '\n');
    } else {
      const comment = value.indexOf(' #');
      if (comment >= 0) value = value.slice(0, comment).trimEnd();
    }

    values[key] = value;
  }
  return values;
}

export function loadEnvFile(filePath: string): StringMap {
  if (!existsSync(filePath)) return {};
  return parseEnvText(readFileSync(filePath, 'utf8'));
}

export function repoRootFromScript(scriptUrl: string): string {
  return resolve(fileURLToPath(new URL('.', scriptUrl)), '../..');
}

export function firstNonEmpty(...values: Array<string | undefined>): string | undefined {
  return values.find((value) => typeof value === 'string' && value.trim().length > 0)?.trim();
}

export function mergeEnv(...maps: StringMap[]): StringMap {
  return Object.assign({}, ...maps);
}

export function hasValue(value: string | undefined): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

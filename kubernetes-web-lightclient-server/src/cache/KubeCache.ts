import * as fse from "fs-extra";
import * as path from "path";
import { randomUUID } from "node:crypto";
import { OTelLogger } from "../OTelContext";
import { NormalizeError } from "../ErrorHandling";

const logger = OTelLogger().createModuleLogger("KubeCache");

export interface CacheEntry {
  data: string; // base64 gzip compressed JSON
  cachedAt: string; // ISO timestamp
  type: string;
  // Secret lists are redacted before caching; entries written by a pod that
  // predates the redaction do not carry this marker and are never served.
  secretsRedacted?: boolean;
}

const DEFAULT_MAX_AGE_MS = 3600000;

function IsSecretType(type: string): boolean {
  return type === "secret" || type === "secrets";
}

export class KubeCache {
  private cacheDir: string;
  private defaultTtl: number;
  private maxAge: number;
  // In-memory copy of the (multi-MB) parsed entries, keyed by raw type. The
  // file is only read once per type on first access; it remains the cold-start
  // fallback. Only valid entries are memoized so a corrupt or unredacted file
  // is re-evaluated on the next request.
  private memory = new Map<string, CacheEntry>();

  constructor(
    dataDir: string,
    defaultTtl: number = 30000,
    maxAge: number = DEFAULT_MAX_AGE_MS,
  ) {
    this.cacheDir = path.join(dataDir, "cache");
    this.defaultTtl = defaultTtl;
    this.maxAge = Math.max(maxAge, defaultTtl);
    this.ensureCacheDir();
  }

  private ensureCacheDir(): void {
    try {
      fse.ensureDirSync(this.cacheDir);
    } catch (error) {
      logger.error(
        `Failed to create cache directory: ${NormalizeError(error).message}`,
        error,
      );
    }
  }

  private getCacheFilePath(type: string): string {
    // Sanitize type to prevent directory traversal
    const sanitized = type.replace(/[^a-zA-Z0-9._-]/g, "_");
    return path.join(this.cacheDir, `${sanitized}.json`);
  }

  public async get(type: string): Promise<CacheEntry | null> {
    const memoized = this.memory.get(type);
    if (memoized) {
      return memoized;
    }
    const filePath = this.getCacheFilePath(type);
    try {
      if (await fse.pathExists(filePath)) {
        const entry = (await fse.readJson(filePath)) as CacheEntry;
        if (entry && entry.data && entry.cachedAt) {
          if (IsSecretType(type) && entry.secretsRedacted !== true) {
            // Unredacted legacy entry: treat it as a miss so it is never served.
            return null;
          }
          this.memory.set(type, entry);
          return entry;
        }
      }
    } catch (error) {
      logger.warn(`Failed to read cache for ${type}: ${NormalizeError(error).message}`);
    }
    return null;
  }

  public async set(type: string, data: string): Promise<void> {
    const entry: CacheEntry = {
      data,
      cachedAt: new Date().toISOString(),
      type,
    };
    if (IsSecretType(type)) {
      // The payload is redacted by the executor before it reaches the cache.
      entry.secretsRedacted = true;
    }
    const filePath = this.getCacheFilePath(type);
    // A unique temp name lets a request-path write and a background refresh for
    // the same type run concurrently without colliding on rename.
    const tmpFilePath = `${filePath}.${process.pid}.${Date.now()}.${randomUUID()}.tmp`;
    try {
      await fse.ensureDir(this.cacheDir);
      // Write to a temporary file first, then rename so a crash mid-write
      // can never leave a truncated entry in place
      await fse.writeJson(tmpFilePath, entry, { spaces: 2 });
      await fse.rename(tmpFilePath, filePath);
      this.memory.set(type, entry);
      logger.debug(`Cache saved for ${type} (${data.length} bytes)`);
    } catch (error) {
      // A lost race with another writer is benign; the next refresh rewrites
      // the entry. Log at warn so a persistent failure is still visible.
      logger.warn(`Failed to save cache for ${type}: ${NormalizeError(error).message}`);
      try {
        await fse.remove(tmpFilePath);
      } catch {
        // Best effort cleanup
      }
    }
  }

  /**
   * Age of an entry in milliseconds, or null when its `cachedAt` is missing or
   * unparsable (an invalid timestamp is never treated as fresh).
   */
  public getEntryAgeMs(entry: CacheEntry | null): number | null {
    if (!entry || typeof entry.cachedAt !== "string") {
      return null;
    }
    const cachedTime = Date.parse(entry.cachedAt);
    if (Number.isNaN(cachedTime)) {
      return null;
    }
    return Date.now() - cachedTime;
  }

  /**
   * True when the entry is older than the maximum served age (or carries an
   * invalid timestamp). Such entries are no longer served.
   */
  public isEntryExpired(entry: CacheEntry | null, maxAge?: number): boolean {
    const age = this.getEntryAgeMs(entry);
    if (age === null) {
      return true;
    }
    return age > (maxAge ?? this.maxAge);
  }

  public isStaleEntry(entry: CacheEntry | null, ttl?: number): boolean {
    if (!entry) {
      return true; // No cache means stale
    }
    const age = this.getEntryAgeMs(entry);
    if (age === null) {
      return true; // An unparsable cachedAt is never fresh
    }
    const effectiveTtl = ttl ?? this.defaultTtl;
    return age > effectiveTtl;
  }

  public async isStale(type: string, ttl?: number): Promise<boolean> {
    return this.isStaleEntry(await this.get(type), ttl);
  }

  public async clear(type: string): Promise<void> {
    const filePath = this.getCacheFilePath(type);
    this.memory.delete(type);
    try {
      await fse.remove(filePath);
      logger.info(`Cache cleared for ${type}`);
    } catch (error) {
      logger.warn(`Failed to clear cache for ${type}: ${NormalizeError(error).message}`);
    }
  }

  public async clearAll(): Promise<void> {
    this.memory.clear();
    try {
      await fse.emptyDir(this.cacheDir);
      logger.info("All cache cleared");
    } catch (error) {
      logger.error(`Failed to clear all cache: ${NormalizeError(error).message}`, error);
    }
  }

  /**
   * Remove Secret cache files written before redaction existed. Runs once at
   * startup so no unredacted Secret manifest is left at rest. Both type
   * aliases (`secret` and `secrets`) are accepted by the cache, so both files
   * are purged.
   */
  public async purgeLegacySecretCache(): Promise<void> {
    const purged: string[] = [];
    for (const type of ["secret", "secrets"]) {
      const filePath = this.getCacheFilePath(type);
      this.memory.delete(type);
      try {
        if (await fse.pathExists(filePath)) {
          await fse.remove(filePath);
          purged.push(path.basename(filePath));
        }
      } catch (error) {
        logger.warn(`Failed to purge legacy secret cache: ${NormalizeError(error).message}`);
      }
    }
    if (purged.length > 0) {
      logger.info(
        `Purged legacy unredacted secret cache (cache/${purged.join(", cache/")})`,
      );
    }
  }

  /**
   * Apply a new freshness window at runtime (config reload). The maximum age
   * never drops below the TTL so a fresh entry is never already expired.
   */
  public reconfigure(defaultTtl: number, maxAge: number = DEFAULT_MAX_AGE_MS): void {
    this.defaultTtl = defaultTtl;
    this.maxAge = Math.max(maxAge, defaultTtl);
  }

  public getCacheDir(): string {
    return this.cacheDir;
  }

  public getDefaultTtl(): number {
    return this.defaultTtl;
  }

  public getMaxAge(): number {
    return this.maxAge;
  }
}

import type { ServerContext } from "@modelcontextprotocol/server";
import type { Skill } from "@modelcontextprotocol/core/ext/skills";
import { SkillsExtension, skillEntry } from "@modelcontextprotocol/server/ext/skills";
import type { SkillSource, SkillReadResult } from "@modelcontextprotocol/server/ext/skills";
import type { Caller } from "./identity";

// Import skill content at build time (Vite raw imports)
import SKILL_MD from "../skills/monthly-sales-review/SKILL.md?raw";
import METRICS_MD from "../skills/monthly-sales-review/references/metrics.md?raw";

// Stockroom's skill URI namespace
const SKILL_ROOT = "skill://stockroom/";

// Module-level cache: shared skill entry computed once from bundled files
let cachedSharedSkill: Skill | null = null;
let cachedSkillFiles: Map<string, string> | null = null;

/**
 * Initialize the shared monthly-sales-review skill using the SDK's skillEntry helper.
 * Called lazily on first access. The SDK parses frontmatter, validates it, and
 * computes SHA-256 digests and byte sizes automatically.
 */
async function initializeSharedSkill(): Promise<void> {
  if (cachedSharedSkill) return; // Already initialized

  // Build the skill entry using the SDK helper
  const files: Record<string, string> = {
    "SKILL.md": SKILL_MD,
    "references/metrics.md": METRICS_MD,
  };

  // skillEntry parses SKILL.md frontmatter, computes digests, validates structure
  const entry = await skillEntry("monthly-sales-review", files, { baseUri: SKILL_ROOT });

  // Cache the entry and file content map
  cachedSharedSkill = entry;

  // Build URI -> content map for reads
  const fileMap = new Map<string, string>();
  fileMap.set(`${SKILL_ROOT}monthly-sales-review/SKILL.md`, SKILL_MD);
  fileMap.set(`${SKILL_ROOT}monthly-sales-review/references/metrics.md`, METRICS_MD);
  cachedSkillFiles = fileMap;
}

/**
 * Stockroom's skill source: serves the shared monthly-sales-review skill
 * to all companies.
 *
 * Future: add per-company playbooks from the database.
 */
class StockroomSkillSource implements SkillSource {
  constructor(private readonly caller: Caller) {}

  /**
   * Lists available skills for this caller.
   * Returns the shared monthly-sales-review skill for all companies.
   */
  async list(
    params: { cursor?: string },
    ctx: ServerContext
  ): Promise<{ skills: Skill[]; nextCursor?: string }> {
    await initializeSharedSkill();

    const skills: Skill[] = [];

    // Always include shared skill
    if (cachedSharedSkill) {
      skills.push(cachedSharedSkill);
    }

    // TODO: Query database for this company's playbook
    // const playbook = await this.getCompanyPlaybook();
    // if (playbook) skills.push(playbook);

    return { skills };
  }

  /**
   * Gets a single skill entry by URI.
   * Supports both listed and unlisted skills.
   */
  async get(uri: string, ctx: ServerContext): Promise<Skill | undefined> {
    await initializeSharedSkill();

    if (uri === `${SKILL_ROOT}monthly-sales-review/SKILL.md`) {
      return cachedSharedSkill ?? undefined;
    }

    // TODO: Check if URI is for this company's playbook
    // return this.getCompanyPlaybook();

    return undefined;
  }

  /**
   * Reads a skill file's content by URI.
   * Returns text content and mime type for markdown files.
   */
  async read(uri: string, ctx: ServerContext): Promise<SkillReadResult | undefined> {
    await initializeSharedSkill();

    if (!cachedSkillFiles) return undefined;

    const content = cachedSkillFiles.get(uri);
    if (!content) {
      // TODO: Check company playbook files
      return undefined;
    }

    return {
      text: content,
      mimeType: "text/markdown",
    };
  }

  // No listResources or readDirectory: skills are discovered via skills/list only
}

/**
 * Creates a SkillsExtension for this request's caller.
 * Returns a fresh extension instance with private caching, scoped to the caller's company.
 */
export function createSkillsExtension(caller: Caller): SkillsExtension {
  const source = new StockroomSkillSource(caller);

  return new SkillsExtension({
    source,
    baseUri: SKILL_ROOT,
    cacheHint: {
      ttlMs: 0,           // No caching (always fresh)
      cacheScope: "private", // Per-signin only (tenant isolation)
    },
  });
}

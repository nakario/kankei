import fs from 'node:fs'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import { Workspace } from './storage'
import { DurableOwner, Graph, Link, TOOL_VERSION, VERSION, anchorAt, fail, isCaptureOrSyntax, stats } from './model'
import {
  accept,
  createLink,
  decide,
  endpoint,
  locate,
  related,
  remove,
  resolveLocator,
  review,
} from './actions'
import { ensureSyncedIndex, indexWorkspace, reconcileWorkspace } from './relocate'
import { findKankeiRoot, hasKankeiLinkbase, listLinkbaseFiles, writeLinkbase } from './linkbase'
import { renderMarkdownReport } from './report'
import { discoverLinkCandidates } from './discover'
import { isStructuredFile, parseStructuredSections } from './structured'
import { SddPreset, isSddPreset } from './sdd'
import { formatWebSectionLocators, isWebPageFile } from './webpage'
import {
  CoverageGranularity,
  CoverageUnitStatus,
  MarkCoverageItem,
  clearCoverageAnnotations,
  computeCoverage,
  formatCoverageMarkdown,
  upsertCoverageAnnotations,
} from './coverage'

const DEFAULT_PROTOCOL_VERSION = '2025-03-26'

export const MCP_TOOLS = [
  {
    name: 'index_workspace',
    description:
      'Re-index the workspace, reconcile committed .kankei/links.json against current files, and return graph statistics.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'check_drift',
    description:
      'Reconcile committed links against current workspace files and report any drifted anchors or relations requiring review.',
    inputSchema: {
      type: 'object',
      properties: {
        format: {
          type: 'string',
          enum: ['json', 'markdown'],
          description: 'Optional report format. Defaults to structured JSON.',
        },
        fast: {
          type: 'boolean',
          description: 'When true, inspect only files referenced by durable links first (falling back to full scan if any linked file moved).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'find_anchors',
    description:
      'Search indexed anchors by label query, workspace-relative file path, anchor kind, or UTF-8 byte offset.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Case-insensitive substring match against anchor label.' },
        path: { type: 'string', description: 'Workspace-relative file path (forward slashes).' },
        kind: {
          type: 'string',
          enum: [
            'definition',
            'use',
            'heading',
            'paragraph',
            'mention',
            'url',
            'request',
            'selection',
            'file',
            'path',
            'directory',
            'region',
          ],
        },
        byte: { type: 'integer', minimum: 0, description: 'UTF-8 byte offset inside path.' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Maximum anchors to return (default 50).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_links',
    description:
      'List links connected to a specific anchor locator (or all links in the workspace) for impact analysis and reverse lookup.',
    inputSchema: {
      type: 'object',
      properties: {
        locator: {
          type: 'string',
          description:
            'Anchor ID, path, path::path (file existence), dir/ (directory), path::unique quote, path::L10-L20, path::#heading, path::bytes=start,end, or image.png::xywh=x,y,w,h. Omit to list all links.',
        },
        direction: {
          type: 'string',
          enum: ['in', 'out', 'both'],
          description: 'Direction relative to locator (default both).',
        },
        rel: { type: 'string', description: 'Filter by relation name (e.g. explains, verifies, illustrates, calls).' },
        includeCodeLinks: {
          type: 'boolean',
          description:
            'Include code-to-code links extracted by tree-sitter (syntax) or captured from LSP (default false, focusing on doc↔code, cross-boundary, and curated links).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'create_link',
    description:
      'Create a durable external link between two spans, files, or directories without modifying source files, and persist to .kankei/links.json.',
    inputSchema: {
      type: 'object',
      required: ['from', 'rel', 'to'],
      properties: {
        from: {
          type: 'string',
          description:
            'Source locator (anchor ID, path, path::path, dir/, path::unique quote, path::L10-L20, path::#heading, path::req=FR-001, path::bytes=start,end, or image.png::xywh=x,y,w,h).',
        },
        rel: {
          type: 'string',
          description: 'Lowercase relation name (e.g. explains, specifies, verifies, illustrates, references, calls).',
        },
        to: {
          type: 'string',
          description:
            'Target locator (anchor ID, path, path::path, dir/, path::unique quote, path::L10-L20, path::#heading, path::req=FR-001, path::bytes=start,end, or image.png::xywh=x,y,w,h).',
        },
        owner: {
          type: 'string',
          enum: ['agent', 'human'],
          description: 'Link owner recorded in .kankei/links.json (default agent).',
        },
        note: {
          type: 'string',
          description:
            'Durable contract statement describing what must stay aligned between source and target (shown to humans and agents in reviews, hooks, and UI).',
        },
        evidence: { type: 'string', description: 'Optional technical provenance or evidence.' },
        reviewedBy: { type: 'string', description: 'Optional reviewer identifier (e.g. agent or username).' },
        shard: {
          type: 'string',
          description: 'Optional shard filename stem under .kankei/links/<shard>.json for large repositories.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'remove_link',
    description: 'Delete a durable link by ID and update .kankei/links.json.',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'string', description: 'Link ID (e.g. l_...).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_reviews',
    description:
      'List all drifted anchors (with relocation candidates and tokens) and pending relations awaiting confirmation or retirement.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'accept_anchor',
    description:
      'Resolve a drifted anchor by accepting a candidate index (0-based) or providing an explicit replacement locator, and persist to .kankei/links.json.',
    inputSchema: {
      type: 'object',
      required: ['id', 'token'],
      properties: {
        id: { type: 'string', description: 'Anchor ID from list_reviews.' },
        token: { type: 'string', description: 'Review token from list_reviews.' },
        candidateIndex: {
          type: 'integer',
          minimum: 0,
          description: '0-based candidate index from list_reviews.',
        },
        locator: {
          type: 'string',
          description:
            'Explicit replacement locator (path, path::path, dir/, dir::entries or dir/*, file::section for JSON/YAML/TOML, file::#section for Markdown/HTML/TSX/JSX, path::quote, path::L10-L20, path::bytes=start,end, or image.png::xywh=x,y,w,h).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'decide_link',
    description:
      'Confirm or retire a pending relation after verifying both endpoints. Omit note on normal confirm to preserve the existing durable contract note; pass note only if the contract itself changed or when retiring.',
    inputSchema: {
      type: 'object',
      required: ['id', 'token', 'decision'],
      properties: {
        id: { type: 'string', description: 'Link ID from list_reviews.' },
        token: { type: 'string', description: 'Review token from list_reviews (reload after accept_anchor).' },
        decision: { type: 'string', enum: ['confirm', 'retire'] },
        note: {
          type: 'string',
          description:
            'Optional replacement contract note. Omit on normal confirm to keep the existing note; pass only when the contract changed or when retiring.',
        },
        reviewedBy: { type: 'string', description: 'Reviewer identifier (default agent).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'sync_links',
    description:
      'Re-index the workspace and write cleanly relocated durable links back to .kankei/links.json.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'discover_links',
    description:
      'Discover a concise, precision-ranked starter set (or next expansion batch) of high-signal doc-to-code link candidates using shared contract tokens, format-aware cross-references, and git co-change history, plus cross-file/contract code-comment reference candidates (commentReferences). Always review candidates semantically before calling create_link.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          description: 'Maximum candidates to return (default 8; keep initial onboarding small and reviewable).',
        },
        minScore: {
          type: 'number',
          minimum: 0,
          description: 'Minimum confidence score threshold (default 3.0).',
        },
        pathPrefix: {
          type: 'string',
          description: 'Optional workspace-relative directory or file prefix to scope discovery when expanding coverage.',
        },
        preset: {
          type: 'string',
          enum: ['sdd', 'spec-kit', 'kiro', 'openspec'],
          description:
            'Optional Spec-Driven Development preset to scope discovery to SDD specs (all SDD layouts, GitHub Spec Kit, AWS Kiro, or OpenSpec).',
        },
        useGit: {
          type: 'boolean',
          description: 'Whether to mine recent git co-change history (default true).',
        },
        includeExisting: {
          type: 'boolean',
          description: 'Include file pairs that already have durable links (default false, so repeated calls surface the next batch).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'inspect_coverage',
    description:
      'Measure segment-level (dense mode: sentences, list items, table rows, and UI text segments) or block-level link coverage across documentation files (Markdown, RST, AsciiDoc, text, HTML, JSX, TSX) and list uncovered segments, needs-human items, and stale annotations.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Optional workspace-relative file path or directory prefix to scope coverage.',
        },
        granularity: {
          type: 'string',
          enum: ['segment', 'block'],
          description: 'Coverage granularity (default segment; in segment mode, multi-segment block links do not mark individual segments covered).',
        },
        status: {
          type: 'string',
          enum: ['all', 'uncovered', 'needs-human', 'exempt', 'covered'],
          description: 'Filter returned segments by status (default uncovered when includeSegments is true, or all).',
        },
        includeSegments: {
          type: 'boolean',
          description: 'Whether to include per-segment details with ready-to-use locators (default true).',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 200,
          description: 'Maximum segment items to return across files (default 50).',
        },
        offset: {
          type: 'integer',
          minimum: 0,
          description: 'Number of matching segment items to skip for pagination (default 0).',
        },
        format: {
          type: 'string',
          enum: ['json', 'markdown'],
          description: 'Optional report format (default json).',
        },
        audit: {
          type: 'boolean',
          description:
            'Run semantic quality audit alongside coverage: detects missing explicit file references, short sub-span masking, long multi-claim single-target segments, normative exempts, and unlinked high-signal docs/tests/configs/sources.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'mark_coverage',
    description:
      'Persistently mark one or more document segments in .kankei/coverage.json as exempt (non-claim/glue text) or needs-human (cannot be resolved by AI; ask human for a hint). Automatically becomes stale if the segment text is later edited.',
    inputSchema: {
      type: 'object',
      required: ['items'],
      properties: {
        items: {
          type: 'array',
          minItems: 1,
          maxItems: 100,
          items: {
            type: 'object',
            required: ['locator', 'status', 'reason'],
            properties: {
              locator: {
                type: 'string',
                description: 'Text span locator for the segment (e.g. locator from inspect_coverage, path::quote, or path::bytes=start,end).',
              },
              status: {
                type: 'string',
                enum: ['exempt', 'needs-human'],
              },
              reason: {
                type: 'string',
                description: 'Why the segment is exempt, or what hint/clarification is needed from a human.',
              },
              hint: {
                type: 'string',
                description: 'Optional human-provided hint or context.',
              },
              owner: {
                type: 'string',
                enum: ['agent', 'human'],
                description: 'Annotation owner (default agent).',
              },
            },
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'clear_coverage',
    description:
      'Remove specific coverage annotations by ID and/or prune stale annotations whose segment text changed or disappeared.',
    inputSchema: {
      type: 'object',
      properties: {
        ids: {
          type: 'array',
          items: { type: 'string' },
          description: 'Annotation IDs (c_...) to remove from .kankei/coverage.json.',
        },
        pruneStale: {
          type: 'boolean',
          description: 'When true, automatically remove all stale annotations whose segments changed or were deleted.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'batch_create_links',
    description:
      'Create multiple durable links in one call (ideal for dense segment-level linking) and persist to .kankei/links.json. Returns created links and any per-item errors.',
    inputSchema: {
      type: 'object',
      required: ['links'],
      properties: {
        links: {
          type: 'array',
          minItems: 1,
          maxItems: 100,
          items: {
            type: 'object',
            required: ['from', 'rel', 'to'],
            properties: {
              from: { type: 'string' },
              rel: { type: 'string' },
              to: { type: 'string' },
              owner: { type: 'string', enum: ['agent', 'human'] },
              note: { type: 'string' },
              evidence: { type: 'string' },
              reviewedBy: { type: 'string' },
              shard: { type: 'string' },
            },
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'batch_resolve_reviews',
    description:
      'Resolve multiple pending anchors and/or pending relations in one call (ideal for maintaining dense links after edits). Anchors are resolved first and link review tokens are refreshed automatically when omitted.',
    inputSchema: {
      type: 'object',
      properties: {
        anchors: {
          type: 'array',
          maxItems: 100,
          items: {
            type: 'object',
            required: ['id'],
            properties: {
              id: { type: 'string' },
              token: { type: 'string', description: 'Optional review token from list_reviews (auto-refreshed if omitted).' },
              candidateIndex: { type: 'integer', minimum: 0 },
              locator: { type: 'string' },
            },
            additionalProperties: false,
          },
        },
        links: {
          type: 'array',
          maxItems: 100,
          items: {
            type: 'object',
            required: ['id', 'decision'],
            properties: {
              id: { type: 'string' },
              token: { type: 'string', description: 'Optional review token from list_reviews (auto-refreshed after anchor resolution if omitted).' },
              decision: { type: 'string', enum: ['confirm', 'retire'] },
              note: { type: 'string' },
              reviewedBy: { type: 'string' },
            },
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
  },
] as const

function requireStr(v: unknown, name: string) {
  if (typeof v !== 'string' || !v) fail('badParams', 'Expected non-empty string for ' + name)
  return v
}

async function ensureIndexed(ws: Workspace): Promise<Graph> {
  return ensureSyncedIndex(ws)
}

const NOT_INITIALIZED_MESSAGE =
  'Kankei is not initialized in this workspace (.kankei/links.json not found). Run `kankei init` to enable.'

function isInitializedWorkspace(ws: Workspace): boolean {
  return listLinkbaseFiles(ws).length > 0
}

function requireInitialized(ws: Workspace) {
  if (!isInitializedWorkspace(ws)) fail('notInitialized', NOT_INITIALIZED_MESSAGE)
}

export async function callMcpTool(ws: Workspace, name: string, args: Record<string, any>) {
  switch (name) {
    case 'index_workspace': {
      requireInitialized(ws)
      const g = await indexWorkspace(ws)
      return { ...stats(g), diagnostics: g.diagnostics }
    }
    case 'check_drift': {
      if (!isInitializedWorkspace(ws)) {
        if (args.format === 'markdown') {
          return { initialized: false, drifted: false, message: NOT_INITIALIZED_MESSAGE, markdown: NOT_INITIALIZED_MESSAGE + '\n' }
        }
        return { initialized: false, drifted: false, message: NOT_INITIALIZED_MESSAGE }
      }
      const g = args.fast ? await reconcileWorkspace(ws, { fast: true }) : await indexWorkspace(ws)
      const s = stats(g)
      const q = review(g)
      const drifted = s.pendingAnchors > 0 || s.pendingLinks > 0
      if (args.format === 'markdown') {
        return { drifted, summary: s, markdown: renderMarkdownReport(g) }
      }
      return { drifted, summary: s, review: q, diagnostics: g.diagnostics }
    }
    case 'find_anchors': {
      if (!isInitializedWorkspace(ws)) {
        return { initialized: false, anchors: [], message: NOT_INITIALIZED_MESSAGE }
      }
      const g = await ensureIndexed(ws)
      if (args.byte !== undefined) {
        if (!Number.isSafeInteger(args.byte) || args.byte < 0) fail('badParams', 'Invalid byte offset')
        const p = requireStr(args.path, 'path')
        const r = g.resources.find((x) => x.path === p)
        if (!r) fail('notFound', 'Unknown path: ' + p)
        ws.current(p, r.revision)
        return anchorAt(g, p, args.byte)
      }
      const query = typeof args.query === 'string' ? args.query.toLowerCase() : undefined
      const limit = Number.isInteger(args.limit) && args.limit > 0 ? Math.min(args.limit, 200) : 50
      const matches = g.anchors
        .filter(
          (a) =>
            (!args.path || a.path === args.path) &&
            (!args.kind || a.kind === args.kind) &&
            (!query || a.label.toLowerCase().includes(query)),
        )
        .slice(0, limit)
      if (args.path && isStructuredFile(args.path) && !args.kind && matches.length < limit) {
        try {
          const doc = ws.read(args.path)
          const sections = parseStructuredSections(doc)
            .filter((s) => Buffer.byteLength(s.exact) <= 16384 && (!query || s.key.toLowerCase().includes(query)))
            .slice(0, limit - matches.length)
            .map((s) => ({
              path: doc.path,
              kind: 'section',
              label: s.key,
              locator: `${doc.path}::${s.key}`,
              startLine: s.startLine,
              endLine: s.endLine,
            }))
          return [...matches, ...sections]
        } catch {
          return matches
        }
      }
      if (args.path && isWebPageFile(args.path) && (!args.kind || args.kind === 'section') && matches.length < limit) {
        try {
          const doc = ws.read(args.path)
          const sections = formatWebSectionLocators(doc)
            .filter(
              ({ section }) =>
                !query ||
                section.id.toLowerCase().includes(query) ||
                section.label.toLowerCase().includes(query),
            )
            .slice(0, limit - matches.length)
            .map(({ section, locator }) => ({
              path: doc.path,
              kind: 'section',
              sectionKind: section.kind,
              label: section.label,
              locator,
              startLine: section.startLine,
              endLine: section.endLine,
            }))
          return [...matches, ...sections]
        } catch {
          return matches
        }
      }
      return matches
    }
    case 'list_links': {
      if (!isInitializedWorkspace(ws)) {
        return { initialized: false, links: [], message: NOT_INITIALIZED_MESSAGE }
      }
      const g = await ensureIndexed(ws)
      const keep = (l: Link) => !!args.includeCodeLinks || !isCaptureOrSyntax(l)
      if (args.locator) {
        const id = resolveLocator(ws, g, requireStr(args.locator, 'locator'))
        return related(ws, g, id, args.direction ?? 'both', args.rel).filter((x) => keep(x.link))
      }
      const byId = new Map(g.anchors.map((a) => [a.id, a]))
      return g.links
        .filter((l) => keep(l) && (!args.rel || l.rel === args.rel))
        .map((link) => ({
          link,
          source: byId.get(link.source),
          target: byId.get(link.target),
        }))
    }
    case 'create_link': {
      requireInitialized(ws)
      await ensureIndexed(ws)
      const owner: DurableOwner = args.owner === 'human' ? 'human' : 'agent'
      let createdId = ''
      const link = await ws.update((g) => {
        const from = locate(ws, g, requireStr(args.from, 'from'))
        const to = locate(ws, g, requireStr(args.to, 'to'))
        const l = createLink(ws, g, from, to, requireStr(args.rel, 'rel'), owner, {
          note: args.note,
          evidence: args.evidence,
          reviewedBy: args.reviewedBy ?? owner,
        })
        createdId = l.id
        return l
      })
      writeLinkbase(ws, ws.load(), { shard: args.shard, linkId: createdId })
      return link
    }
    case 'remove_link': {
      requireInitialized(ws)
      await ensureIndexed(ws)
      const removed = await ws.update((g) => remove(g, requireStr(args.id, 'id')))
      writeLinkbase(ws, ws.load())
      return removed
    }
    case 'list_reviews': {
      if (!isInitializedWorkspace(ws)) {
        return { initialized: false, anchors: [], links: [], message: NOT_INITIALIZED_MESSAGE }
      }
      const g = await indexWorkspace(ws)
      return review(g)
    }
    case 'accept_anchor': {
      requireInitialized(ws)
      const id = requireStr(args.id, 'id')
      const token = requireStr(args.token, 'token')
      const hasIdx = args.candidateIndex !== undefined
      const hasLoc = args.locator !== undefined
      if (hasIdx === hasLoc) fail('badParams', 'Provide exactly one of candidateIndex or locator')
      const updated = await ws.update((g) => {
        const choice = hasIdx ? Number(args.candidateIndex) : locate(ws, g, requireStr(args.locator, 'locator'))
        if (typeof choice === 'string') fail('badParams', 'Provide a file locator, not an anchor ID')
        return accept(ws, g, id, token, choice)
      })
      writeLinkbase(ws, ws.load())
      return updated
    }
    case 'decide_link': {
      requireInitialized(ws)
      const id = requireStr(args.id, 'id')
      const token = requireStr(args.token, 'token')
      const decision = args.decision
      if (decision !== 'confirm' && decision !== 'retire')
        fail('badParams', 'decision must be confirm or retire')
      const updated = await ws.update((g) =>
        decide(ws, g, id, token, decision, {
          note: args.note,
          reviewedBy: args.reviewedBy ?? 'agent',
        }),
      )
      writeLinkbase(ws, ws.load())
      return updated
    }
    case 'sync_links': {
      requireInitialized(ws)
      const g = await indexWorkspace(ws, { syncLinkbase: true })
      return { synced: true, ...stats(g), diagnostics: g.diagnostics }
    }
    case 'discover_links': {
      if (!isInitializedWorkspace(ws)) {
        return { initialized: false, candidates: [], message: NOT_INITIALIZED_MESSAGE }
      }
      const limit = args.limit !== undefined ? Number(args.limit) : undefined
      if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 50))
        fail('badParams', 'limit must be an integer between 1 and 50')
      const minScore = args.minScore !== undefined ? Number(args.minScore) : undefined
      if (minScore !== undefined && (!Number.isFinite(minScore) || minScore < 0))
        fail('badParams', 'minScore must be a non-negative number')
      let preset: SddPreset | undefined
      if (args.preset !== undefined) {
        if (typeof args.preset !== 'string' || !isSddPreset(args.preset))
          fail('badParams', 'preset must be one of: sdd, spec-kit, kiro, openspec')
        preset = args.preset
      }
      return discoverLinkCandidates(ws, {
        limit,
        minScore,
        pathPrefix: typeof args.pathPrefix === 'string' ? args.pathPrefix : undefined,
        preset,
        useGit: args.useGit !== undefined ? !!args.useGit : true,
        includeExisting: !!args.includeExisting,
      })
    }
    case 'inspect_coverage': {
      if (!isInitializedWorkspace(ws)) {
        return { initialized: false, message: NOT_INITIALIZED_MESSAGE }
      }
      const granularity = (args.granularity ?? 'segment') as CoverageGranularity
      if (granularity !== 'segment' && granularity !== 'block')
        fail('badParams', 'granularity must be segment or block')
      const status = (args.status ?? 'uncovered') as CoverageUnitStatus | 'all'
      if (!['all', 'covered', 'uncovered', 'needs-human', 'exempt'].includes(status))
        fail('badParams', 'status must be all, covered, uncovered, needs-human, or exempt')
      const includeSegments = args.includeSegments !== undefined ? !!args.includeSegments : true
      const limit =
        args.limit !== undefined
          ? Number.isInteger(args.limit) && args.limit >= 1 && args.limit <= 200
            ? args.limit
            : fail('badParams', 'limit must be an integer between 1 and 200')
          : 50
      const offset =
        args.offset !== undefined
          ? Number.isInteger(args.offset) && args.offset >= 0
            ? args.offset
            : fail('badParams', 'offset must be a non-negative integer')
          : 0
      const g = await ensureIndexed(ws)
      const report = computeCoverage(ws, g, {
        path: typeof args.path === 'string' ? args.path : undefined,
        granularity,
        status,
        includeSegments,
        limit,
        offset,
        audit: !!args.audit,
      })
      if (args.format === 'markdown') {
        return {
          summary: report.summary,
          ...(report.audit ? { audit: report.audit.summary } : {}),
          markdown: formatCoverageMarkdown(report),
        }
      }
      return report
    }
    case 'mark_coverage': {
      requireInitialized(ws)
      if (!Array.isArray(args.items) || args.items.length === 0 || args.items.length > 100)
        fail('badParams', 'items must be a non-empty array of up to 100 entries')
      const g = await ensureIndexed(ws)
      const resolvedItems: MarkCoverageItem[] = []
      const errors: { index: number; locator?: string; code: string; message: string }[] = []
      for (let i = 0; i < args.items.length; i++) {
        const item = args.items[i]
        try {
          if (!item || typeof item !== 'object') fail('badParams', 'Expected object item')
          const locator = requireStr(item.locator, 'locator')
          const st = item.status
          if (st !== 'exempt' && st !== 'needs-human') fail('badParams', 'status must be exempt or needs-human')
          const reason = requireStr(item.reason, 'reason')
          const ep = endpoint(ws, g, locate(ws, g, locator))
          if (ep.binding.kind !== 'text') fail('badSelector', 'Coverage annotations require a text span locator')
          resolvedItems.push({
            path: ep.path,
            binding: ep.binding,
            status: st,
            reason,
            hint: typeof item.hint === 'string' ? item.hint : undefined,
            owner: item.owner === 'human' ? 'human' : 'agent',
          })
        } catch (err: any) {
          errors.push({
            index: i,
            locator: typeof item?.locator === 'string' ? item.locator : undefined,
            code: err.code ?? 'error',
            message: err.message ?? String(err),
          })
        }
      }
      const saved = resolvedItems.length ? upsertCoverageAnnotations(ws, resolvedItems) : { saved: [], total: 0 }
      return { saved: saved.saved, total: saved.total, errors }
    }
    case 'clear_coverage': {
      requireInitialized(ws)
      const ids = Array.isArray(args.ids) ? args.ids.filter((x: unknown): x is string => typeof x === 'string') : []
      const pruneStale = !!args.pruneStale
      if (!ids.length && !pruneStale) fail('badParams', 'Provide ids and/or pruneStale: true')
      const g = await ensureIndexed(ws)
      return clearCoverageAnnotations(ws, g, { ids, pruneStale })
    }
    case 'batch_create_links': {
      requireInitialized(ws)
      if (!Array.isArray(args.links) || args.links.length === 0 || args.links.length > 100)
        fail('badParams', 'links must be a non-empty array of up to 100 entries')
      await ensureIndexed(ws)
      const created: Link[] = []
      const errors: { index: number; from?: string; to?: string; code: string; message: string }[] = []
      const shardGroups = new Map<string, string[]>()
      const defaultLinkIds: string[] = []

      await ws.update((g) => {
        for (let i = 0; i < args.links.length; i++) {
          const item = args.links[i]
          try {
            if (!item || typeof item !== 'object') fail('badParams', 'Expected link object')
            const fromStr = requireStr(item.from, 'from')
            const relStr = requireStr(item.rel, 'rel')
            const toStr = requireStr(item.to, 'to')
            const owner: DurableOwner = item.owner === 'human' ? 'human' : 'agent'
            const from = locate(ws, g, fromStr)
            const to = locate(ws, g, toStr)
            const l = createLink(ws, g, from, to, relStr, owner, {
              note: item.note,
              evidence: item.evidence,
              reviewedBy: item.reviewedBy ?? owner,
            })
            created.push(l)
            if (typeof item.shard === 'string' && item.shard) {
              const arr = shardGroups.get(item.shard)
              if (arr) arr.push(l.id)
              else shardGroups.set(item.shard, [l.id])
            } else {
              defaultLinkIds.push(l.id)
            }
          } catch (err: any) {
            errors.push({
              index: i,
              from: typeof item?.from === 'string' ? item.from : undefined,
              to: typeof item?.to === 'string' ? item.to : undefined,
              code: err.code ?? 'error',
              message: err.message ?? String(err),
            })
          }
        }
      })

      if (created.length) {
        const latest = ws.load()
        for (const [shard, linkIds] of shardGroups) {
          writeLinkbase(ws, latest, { shard, linkIds })
        }
        if (defaultLinkIds.length) {
          writeLinkbase(ws, latest, { linkIds: defaultLinkIds })
        }
      }
      return { created, errors }
    }
    case 'batch_resolve_reviews': {
      requireInitialized(ws)
      const anchorItems = Array.isArray(args.anchors) ? args.anchors : []
      const linkItems = Array.isArray(args.links) ? args.links : []
      if (!anchorItems.length && !linkItems.length)
        fail('badParams', 'Provide at least one anchor or link item to resolve')

      const resolvedAnchors: any[] = []
      const resolvedLinks: any[] = []
      const errors: { kind: 'anchor' | 'link'; index: number; id?: string; code: string; message: string }[] = []

      await ws.update((g) => {
        // 1. Resolve anchors first
        for (let i = 0; i < anchorItems.length; i++) {
          const item = anchorItems[i]
          try {
            if (!item || typeof item !== 'object') fail('badParams', 'Expected anchor object')
            const id = requireStr(item.id, 'id')
            const hasIdx = item.candidateIndex !== undefined
            const hasLoc = item.locator !== undefined
            if (hasIdx === hasLoc) fail('badParams', 'Provide exactly one of candidateIndex or locator')
            let token = typeof item.token === 'string' && item.token ? item.token : undefined
            if (!token) {
              const found = review(g).anchors.find((x) => x.anchor.id === id)
              if (!found) fail('notPending', 'Anchor is not awaiting review: ' + id)
              token = found.token
            }
            const choice = hasIdx ? Number(item.candidateIndex) : locate(ws, g, requireStr(item.locator, 'locator'))
            if (typeof choice === 'string') fail('badParams', 'Provide a file locator, not an anchor ID')
            resolvedAnchors.push(accept(ws, g, id, token, choice))
          } catch (err: any) {
            errors.push({
              kind: 'anchor',
              index: i,
              id: typeof item?.id === 'string' ? item.id : undefined,
              code: err.code ?? 'error',
              message: err.message ?? String(err),
            })
          }
        }

        // 2. Resolve links (refreshing tokens after anchor resolution when omitted)
        for (let i = 0; i < linkItems.length; i++) {
          const item = linkItems[i]
          try {
            if (!item || typeof item !== 'object') fail('badParams', 'Expected link object')
            const id = requireStr(item.id, 'id')
            const decision = item.decision
            if (decision !== 'confirm' && decision !== 'retire')
              fail('badParams', 'decision must be confirm or retire')
            let token = typeof item.token === 'string' && item.token ? item.token : undefined
            if (!token) {
              const found = review(g).links.find((x) => x.link.id === id)
              if (!found) fail('notPending', 'Link is not awaiting review: ' + id)
              token = found.token
            }
            resolvedLinks.push(
              decide(ws, g, id, token, decision, {
                note: item.note,
                reviewedBy: item.reviewedBy ?? 'agent',
              }),
            )
          } catch (err: any) {
            errors.push({
              kind: 'link',
              index: i,
              id: typeof item?.id === 'string' ? item.id : undefined,
              code: err.code ?? 'error',
              message: err.message ?? String(err),
            })
          }
        }
      })

      if (resolvedAnchors.length || resolvedLinks.length) {
        writeLinkbase(ws, ws.load())
      }
      return { anchors: resolvedAnchors, links: resolvedLinks, errors }
    }
    default:
      fail('methodNotFound', 'Unknown MCP tool: ' + name)
  }
}

function uriOrPathToDir(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined
  let candidate: string
  if (value.startsWith('file://')) {
    try {
      candidate = fileURLToPath(value)
    } catch {
      return undefined
    }
  } else {
    candidate = value
  }
  try {
    const real = fs.realpathSync(candidate)
    if (fs.statSync(real).isDirectory()) return real
  } catch {
    // Ignore non-existent or inaccessible paths.
  }
  return undefined
}

function dedupeDirs(rawItems: unknown[]): string[] {
  const dirs: string[] = []
  const seen = new Set<string>()
  for (const item of rawItems) {
    const dir = uriOrPathToDir(item)
    if (dir && !seen.has(dir)) {
      seen.add(dir)
      dirs.push(dir)
    }
  }
  return dirs
}

function extractInitRootCandidates(params: Record<string, any> | undefined): string[] {
  if (!params || typeof params !== 'object') return []
  const raw: unknown[] = []
  if (Array.isArray(params.workspaceFolders)) {
    for (const folder of params.workspaceFolders) {
      if (typeof folder === 'string') {
        raw.push(folder)
      } else if (folder && typeof folder === 'object') {
        if (typeof folder.uri === 'string') raw.push(folder.uri)
        else if (typeof folder.path === 'string') raw.push(folder.path)
      }
    }
  }
  if (typeof params.rootUri === 'string') raw.push(params.rootUri)
  if (typeof params.rootPath === 'string') raw.push(params.rootPath)
  return dedupeDirs(raw)
}

function extractRootsListCandidates(result: unknown): string[] {
  if (!result || typeof result !== 'object') return []
  const roots = (result as { roots?: unknown }).roots
  if (!Array.isArray(roots)) return []
  const raw: unknown[] = []
  for (const entry of roots) {
    if (typeof entry === 'string') raw.push(entry)
    else if (entry && typeof entry === 'object' && typeof (entry as any).uri === 'string') raw.push((entry as any).uri)
  }
  return dedupeDirs(raw)
}

function selectWorkspaceRoot(candidates: string[]): string | undefined {
  if (candidates.length === 0) return undefined
  for (const dir of candidates) {
    if (hasKankeiLinkbase(dir)) return dir
  }
  for (const dir of candidates) {
    const found = findKankeiRoot(dir)
    if (found) return found
  }
  return candidates[0]
}

async function handleMcpRequest(ws: Workspace, msg: any) {
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } }
  }
  // Notifications have no id and expect no response.
  if (msg.id === undefined) return undefined

  const base = { jsonrpc: '2.0', id: msg.id }
  try {
    switch (msg.method) {
      case 'initialize': {
        const requested = typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : undefined
        return {
          ...base,
          result: {
            protocolVersion: requested || DEFAULT_PROTOCOL_VERSION,
            capabilities: { tools: {} },
            serverInfo: { name: 'kankei', version: TOOL_VERSION, kankei: VERSION },
          },
        }
      }
      case 'ping':
        return { ...base, result: {} }
      case 'tools/list':
        return { ...base, result: { tools: MCP_TOOLS } }
      case 'tools/call': {
        const params = msg.params ?? {}
        const toolName = requireStr(params.name, 'name')
        const toolArgs = params.arguments && typeof params.arguments === 'object' ? params.arguments : {}
        try {
          const data = await callMcpTool(ws, toolName, toolArgs)
          return {
            ...base,
            result: {
              content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
            },
          }
        } catch (err: any) {
          return {
            ...base,
            result: {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({ code: err.code ?? 'error', message: err.message }, null, 2),
                },
              ],
            },
          }
        }
      }
      default:
        return {
          ...base,
          error: { code: -32601, message: 'Method not found: ' + msg.method },
        }
    }
  } catch (e: any) {
    return {
      ...base,
      error: {
        code: e.code === 'badParams' ? -32602 : -32603,
        message: e.message ?? 'Internal error',
      },
    }
  }
}

export async function handleMcpMessage(ws: Workspace, line: string) {
  let msg: any
  try {
    msg = JSON.parse(line)
  } catch {
    return { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }
  }
  return handleMcpRequest(ws, msg)
}

export type ServeMcpOptions = {
  fixedRoot?: boolean
  input?: NodeJS.ReadableStream
  output?: NodeJS.WritableStream
  rootsTimeoutMs?: number
}

export async function serveMcp(ws: Workspace, opts?: ServeMcpOptions) {
  let currentWs = ws
  const fixedRoot = !!opts?.fixedRoot
  const input = opts?.input ?? process.stdin
  const output = opts?.output ?? process.stdout
  const rootsTimeoutMs = opts?.rootsTimeoutMs ?? 5000

  let clientSupportsRoots = false
  let rootsRequested = false
  let rootsGeneration = 0
  let nextServerRequestId = 1
  let pendingRootsRefresh: Promise<void> | undefined
  let inputClosed = false

  const pendingRequests = new Map<
    string | number,
    { resolve: (result: unknown) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }
  >()

  const writeMessage = (msg: unknown) => {
    output.write(JSON.stringify(msg) + '\n')
  }

  const applyRootCandidates = (candidates: string[]) => {
    if (fixedRoot) return
    const selected = selectWorkspaceRoot(candidates)
    if (selected && selected !== currentWs.root) {
      try {
        currentWs = new Workspace(selected)
      } catch {
        // Keep current workspace if the candidate directory is unavailable.
      }
    }
  }

  const sendServerRequest = (method: string, params?: Record<string, unknown>): Promise<unknown> => {
    if (inputClosed) return Promise.reject(new Error('MCP input stream closed'))
    const id = `kankei-server-${nextServerRequestId++}`
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingRequests.delete(id)
        reject(new Error(`MCP request ${method} timed out`))
      }, rootsTimeoutMs)
      timer.unref?.()
      pendingRequests.set(id, { resolve, reject, timer })
      try {
        writeMessage(params ? { jsonrpc: '2.0', id, method, params } : { jsonrpc: '2.0', id, method })
      } catch (err: any) {
        clearTimeout(timer)
        pendingRequests.delete(id)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  const startRootsRefresh = (): Promise<void> => {
    if (fixedRoot) return Promise.resolve()
    rootsRequested = true
    const gen = ++rootsGeneration
    const p = sendServerRequest('roots/list')
      .then((res) => {
        if (gen !== rootsGeneration) return
        applyRootCandidates(extractRootsListCandidates(res))
      })
      .catch(() => {
        // Keep current workspace as fallback when client does not respond or errors.
      })
      .finally(() => {
        if (pendingRootsRefresh === p) pendingRootsRefresh = undefined
      })
    pendingRootsRefresh = p
    return p
  }

  const ensureRootsSynced = async () => {
    if (fixedRoot) return
    if (clientSupportsRoots && !rootsRequested) {
      startRootsRefresh()
    }
    while (pendingRootsRefresh) {
      await pendingRootsRefresh
    }
  }

  const rl = readline.createInterface({ input, crlfDelay: Infinity })
  let queue = Promise.resolve()

  await new Promise<void>((resolve) => {
    rl.on('line', (line) => {
      if (!line.trim()) return
      let msg: any
      try {
        msg = JSON.parse(line)
      } catch {
        queue = queue.then(() => {
          writeMessage({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
        })
        return
      }

      // Handle responses to server-initiated JSON-RPC requests immediately so we never deadlock.
      if (
        msg &&
        typeof msg === 'object' &&
        msg.jsonrpc === '2.0' &&
        msg.method === undefined &&
        msg.id !== undefined &&
        ('result' in msg || 'error' in msg)
      ) {
        const pending = pendingRequests.get(msg.id)
        if (pending) {
          clearTimeout(pending.timer)
          pendingRequests.delete(msg.id)
          if ('error' in msg && msg.error) {
            pending.reject(new Error(msg.error?.message ?? 'RPC error'))
          } else {
            pending.resolve(msg.result)
          }
        }
        return
      }

      queue = queue.then(async () => {
        if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
          writeMessage({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } })
          return
        }

        if (msg.id === undefined) {
          if (msg.method === 'notifications/initialized') {
            if (!fixedRoot && clientSupportsRoots && !rootsRequested) {
              startRootsRefresh()
            }
          } else if (msg.method === 'notifications/roots/list_changed') {
            if (!fixedRoot) {
              startRootsRefresh()
            }
          }
          return
        }

        if (msg.method === 'initialize') {
          if (msg.params && typeof msg.params === 'object') {
            if (msg.params.capabilities && typeof msg.params.capabilities === 'object' && msg.params.capabilities.roots) {
              clientSupportsRoots = true
            }
            if (!fixedRoot) {
              applyRootCandidates(extractInitRootCandidates(msg.params))
            }
          }
          const result = await handleMcpRequest(currentWs, msg)
          if (result) writeMessage(result)
          return
        }

        if (msg.method === 'tools/call') {
          await ensureRootsSynced()
        }

        const result = await handleMcpRequest(currentWs, msg)
        if (result) writeMessage(result)
      })
    })

    rl.on('close', () => {
      inputClosed = true
      for (const pending of pendingRequests.values()) {
        clearTimeout(pending.timer)
        pending.reject(new Error('MCP input stream closed'))
      }
      pendingRequests.clear()
      queue.finally(resolve)
    })
  })
}

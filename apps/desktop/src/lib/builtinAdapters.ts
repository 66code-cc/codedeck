import rawAdapters from '../../../../registry/adapters/index.json'
import type { AgentAdapterManifest, DetectedAgentStatus } from '@codedeck/shared/types'

/**
 * Instant 0ms fallback adapter list so QuickStart & AgentsPage render immediately
 * without a blank wait screen while Rust's <200ms local detection finishes in background.
 */
export const INITIAL_BUILTIN_AGENTS: DetectedAgentStatus[] = (
  rawAdapters as unknown as AgentAdapterManifest[]
).map((adapter) => ({
  adapter,
  installed: false,
  version: null,
  executablePath: null,
  configExists: false,
  configPath: null,
  configuredProvider: null,
  activeProfileId: null,
  hasSnapshot: false,
  doctorIssues: [],
}))

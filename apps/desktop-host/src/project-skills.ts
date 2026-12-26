/** Project-local skill discovery that does not depend on the nearest Git repository root. */

import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import * as SkillFileSystem from '@deepseek-ai/dsh-skill-filesystem'

/**
 * Mount the official filesystem skill provider in each new Agent's scope for `<projectHome>/skills`.
 * The Agent-scoped provider outranks the preset provider for same-name skills, so project skills remain
 * authoritative even when the project root is nested inside a larger Git repository. The rest of the
 * preset's skill catalog is still inherited, and each provider is disposed with its Agent scope.
 * @param ctx - Project Host root context.
 * @param projectHome - Validated project data directory (`<root>/.dsh`).
 * @returns Nothing; the listener lives with the Host context and its providers live with their Agent scopes.
 */
export function installProjectSkillDiscovery(ctx: Context, projectHome: string): void {
  const customSkillDirs = [join(projectHome, 'skills')]
  ctx.on('agent/created', async ({ agent }) => {
    await agent.ctx.plugin(SkillFileSystem, {
      includeDefaultRoots: false,
      customSkillDirs,
    })
  })
}

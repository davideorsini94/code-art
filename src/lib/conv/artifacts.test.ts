import { describe, expect, it } from 'vitest'
import { conversationArtifacts } from './artifacts'
import type { ChatItem } from '../types'

const A = 'https://claude.ai/artifact/RfwooNPEqurSxvSddBeDMd'
const B = 'https://claude.ai/artifact/RFPMDnHpf3bpkky86XE3c4'
const TYPE = 'https://claude.ai/artifact/8jTsAFQMFDb2oA8MsPJ2eL'
const tool = (id: string, name: string, input: unknown, result: string | null): ChatItem => ({ kind: 'tool', id, name, input, result, ok: true, parentId: null, filePath: null })
const ai = (id: string, text: string): ChatItem => ({ kind: 'assistant', id, text })

describe('conversationArtifacts', () => {
  it('published artifacts, newest first, without duplicates, titled from the publish tool', () => {
    const items: ChatItem[] = [
      tool('t1', 'mcp__claude-artifacts__publish_version', { title: 'Presentazione CENES', content: '<!DOCTYPE html>' }, `Created a new Artifact at ${A} (version 1793722054-e6ac)`),
      ai('a1', `Ecco la presentazione: ${A}.`),
      tool('t2', 'mcp__claude-artifacts__publish_files', { title: 'Dashboard', files: [] }, `Created a new Artifact at ${B} (version 1)`),
      tool('t3', 'mcp__claude-artifacts__publish_files', { slug: 'x', files: [] }, `Updated the Artifact at ${A} (Version 2, version id 1793722119-1b36) with /Users/dev/x`),
    ]
    expect(conversationArtifacts(items)).toEqual([
      { id: 'RfwooNPEqurSxvSddBeDMd', url: A, title: 'Presentazione CENES' },
      { id: 'RFPMDnHpf3bpkky86XE3c4', url: B, title: 'Dashboard' },
    ])
  })

  it('links Claude writes count too; a markdown link text is the title', () => {
    expect(conversationArtifacts([ai('a1', `La [dashboard del piano](${B}) è aggiornata, e anche ${A}`)])).toEqual([
      { id: 'RfwooNPEqurSxvSddBeDMd', url: A, title: null },
      { id: 'RFPMDnHpf3bpkky86XE3c4', url: B, title: 'dashboard del piano' },
    ])
  })

  it('other links in tool results (artifact types, reads) are not your artifacts', () => {
    const items: ChatItem[] = [
      tool('t1', 'mcp__claude-artifacts__list_types', {}, `- [core] "Slides" — type_url: ${TYPE}`),
      tool('t2', 'mcp__claude-artifacts__read_artifact', { slug: A }, `{"slug":"x","url":"${A}"}`),
      tool('t3', 'Bash', { command: `echo ${A}` }, `Created a new Artifact at ${A}`),
      tool('t4', 'mcp__claude-artifacts__publish_version', { title: 'In corso' }, null),
    ]
    expect(conversationArtifacts(items)).toEqual([])
  })

  it('a later title wins (renamed on republish)', () => {
    const items: ChatItem[] = [
      tool('t1', 'mcp__claude-artifacts__publish_version', { title: 'Bozza' }, `Created a new Artifact at ${A} (version 1)`),
      tool('t2', 'mcp__claude-artifacts__publish_version', { slug: 'RfwooNPEqurSxvSddBeDMd', title: 'Finale' }, `Updated the Artifact at ${A} (Version 2)`),
      ai('a1', `[link](${A})`),
    ]
    expect(conversationArtifacts(items)).toEqual([{ id: 'RfwooNPEqurSxvSddBeDMd', url: A, title: 'Finale' }])
  })
})

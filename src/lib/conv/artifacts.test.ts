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

  it('the built-in Artifact tool (as Claude Code calls it): title when creating', () => {
    const items: ChatItem[] = [
      tool('t1', 'Artifact', { action: 'publish', type_url: TYPE, title: 'JMS Surgical Sets & Photo Plan' }, `Created a new Artifact at ${A} (version 1) from the Artifact type ${TYPE} (release 2)`),
      tool('t2', 'Artifact', { action: 'publish', url: A, files: {} }, `Updated the Artifact at ${A} (Version 2, version id 3)`),
    ]
    expect(conversationArtifacts(items)).toEqual([{ id: 'RfwooNPEqurSxvSddBeDMd', url: A, title: 'JMS Surgical Sets & Photo Plan' }])
  })

  it('without a title: the publish description (first clause), then the published file name', () => {
    const items: ChatItem[] = [
      tool('t1', 'Artifact', { file_path: '/Users/dev/scratch/avanzamento-jarvis.html', icon: 'progress', description: 'Stato in tempo reale della costruzione di Jarvis: task, revisioni e attività in parallelo' },
        `Published /Users/dev/scratch/avanzamento-jarvis.html at ${B} (Version 1, version id 1)`),
      tool('t2', 'Artifact', { file_path: '/Users/dev/scratch/piano_migrazione-db.html' }, `Published /Users/dev/scratch/piano_migrazione-db.html at ${A} (Version 1)`),
    ]
    expect(conversationArtifacts(items)).toEqual([
      { id: 'RfwooNPEqurSxvSddBeDMd', url: A, title: 'Piano migrazione db' },
      { id: 'RFPMDnHpf3bpkky86XE3c4', url: B, title: 'Stato in tempo reale della costruzione di Jarvis' },
    ])
  })

  it('an artifact read in the conversation is titled from its page; one only opened still counts', () => {
    const items: ChatItem[] = [
      tool('t1', 'Artifact', { action: 'read', url: B }, `[Artifact c45d (version 1) — owned by you] <cowritten-artifact-html><html><head><title>Avanzamento Jarvis</title></head></html>`),
      tool('t2', 'Artifact', { action: 'open', url: A }, `Opened the Artifact at ${A} for the user. Nothing was published or changed.`),
    ]
    expect(conversationArtifacts(items)).toEqual([
      { id: 'RfwooNPEqurSxvSddBeDMd', url: A, title: null },
      { id: 'RFPMDnHpf3bpkky86XE3c4', url: B, title: 'Avanzamento Jarvis' },
    ])
  })

  it('a link Claude introduces with a bold label is titled from the label', () => {
    expect(conversationArtifacts([ai('a1', `Ho preparato:\n- **Presentazione di 10 slide:** ${A}. Per ora la vedi solo tu.\nM1 è al 47%: ${B}`)])).toEqual([
      { id: 'RFPMDnHpf3bpkky86XE3c4', url: B, title: null },
      { id: 'RfwooNPEqurSxvSddBeDMd', url: A, title: 'Presentazione di 10 slide' },
    ])
  })
})

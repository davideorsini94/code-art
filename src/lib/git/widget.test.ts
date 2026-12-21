import { describe, expect, it } from 'vitest'
import { branchLabel, initials, tintOf } from './widget'
import type { GitRepoStatus } from '../types'

const st = (branch: string | null, detached = false): GitRepoStatus => ({ root: '/r', branch, upstream: null, ahead: 0, behind: 0, detached, merging: false, entries: [], truncated: false })

describe('widget progetto', () => {
  it('iniziali: prime lettere delle prime due parole, altrimenti le prime due lettere', () => {
    expect(initials('code-art')).toBe('CA')
    expect(initials('my project x')).toBe('MP')
    expect(initials('demo')).toBe('DE')
    expect(initials('x')).toBe('X')
    expect(initials('')).toBe('?')
  })
  it('il colore dipende solo dal nome', () => {
    expect(tintOf('code-art')).toBe(tintOf('code-art'))
    expect(['accent', 'work', 'wait', 'err']).toContain(tintOf('qualsiasi'))
  })
})

describe('widget branch', () => {
  it('nessun repository noto: il branch mostrato (o niente)', () => {
    expect(branchLabel([], {}, 'main')).toBe('main')
    expect(branchLabel([], {}, null)).toBeNull()
  })
  it('un repository: il branch mostrato', () => {
    expect(branchLabel(['/a'], { '/a': st('develop') }, 'develop')).toBe('develop')
  })
  it('più repository sullo stesso branch: quel branch', () => {
    expect(branchLabel(['/a', '/b'], { '/a': st('main'), '/b': st('main') }, 'main')).toBe('main')
  })
  it('più repository su branch diversi: quanti sono', () => {
    expect(branchLabel(['/a', '/b', '/c'], { '/a': st('main'), '/b': st('dev'), '/c': st('main') }, 'main')).toBe('3 repository')
  })
  it('un HEAD staccato conta come diverso', () => {
    expect(branchLabel(['/a', '/b'], { '/a': st('main'), '/b': st(null, true) }, 'main')).toBe('2 repository')
  })
})

describe('nome del repository', () => {
  it('percorso relativo alla cartella del progetto che lo contiene; la cartella stessa per nome', async () => {
    const { repoTitle } = await import('./widget')
    expect(repoTitle('/Users/dev/w/api', ['/Users/dev/w'])).toBe('api')
    expect(repoTitle('/Users/dev/w/apps/web/', ['/Users/dev/w/'])).toBe('apps/web')
    expect(repoTitle('/Users/dev/w', ['/Users/dev/w'])).toBe('w')
  })
})

describe('percorso nella barra di stato', () => {
  it('cartella del progetto › cartelle › file', async () => {
    const { crumbs } = await import('./widget')
    expect(crumbs('/Users/dev/w/web/src/login.ts', ['/Users/dev/w'])).toEqual(['w', 'web', 'src', 'login.ts'])
    expect(crumbs('/Users/dev/w/a.md', ['/Users/dev/w/'])).toEqual(['w', 'a.md'])
  })
  it('fuori dal progetto (file del server, ecc.): le ultime tre parti', async () => {
    const { crumbs } = await import('./widget')
    expect(crumbs('/srv/app/conf/nginx/site.conf', ['/Users/dev/w'])).toEqual(['conf', 'nginx', 'site.conf'])
  })
})

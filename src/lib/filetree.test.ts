import { describe, expect, it } from 'vitest'
import { gitTargets, rangeBetween, stemLength, topmost, visibleRows } from './filetree'
import type { GitRepoStatus, GitStatusEntry } from './types'

const R = '/Users/dev/app'
const file = (path: string) => ({ name: path.split('/').pop()!, path, isDir: false, ignored: false })
const dir = (path: string) => ({ ...file(path), isDir: true })
const st = (path: string, over: Partial<GitStatusEntry> = {}): GitStatusEntry => ({ path, origPath: null, staged: null, unstaged: 'M', conflict: false, untracked: false, ...over })
const repo = (root: string, entries: GitStatusEntry[]): GitRepoStatus => ({ root, branch: 'main', upstream: null, ahead: 0, behind: 0, detached: false, merging: false, truncated: false, entries })

describe('filetree', () => {
  it('visible rows follow the open folders, in order', () => {
    const children = { [R]: [dir(`${R}/src`), file(`${R}/a.ts`)], [`${R}/src`]: [file(`${R}/src/b.ts`)] }
    expect(visibleRows([R], children, { [R]: true }).map((r) => r.path)).toEqual([R, `${R}/src`, `${R}/a.ts`])
    expect(visibleRows([R], children, { [R]: true, [`${R}/src`]: true }).map((r) => r.path)).toEqual([R, `${R}/src`, `${R}/src/b.ts`, `${R}/a.ts`])
  })

  it('range works both ways; an end no longer visible gives only the other', () => {
    const o = ['a', 'b', 'c', 'd']
    expect(rangeBetween(o, 'b', 'd')).toEqual(['b', 'c', 'd'])
    expect(rangeBetween(o, 'd', 'b')).toEqual(['b', 'c', 'd'])
    expect(rangeBetween(o, 'x', 'b')).toEqual(['b'])
  })

  it('a selected folder absorbs what it contains, not its namesakes', () => {
    expect(topmost([`${R}/src/b.ts`, `${R}/src`, `${R}/src2/c.ts`])).toEqual([`${R}/src`, `${R}/src2/c.ts`])
  })

  it('git entries under the selection, by repository; renames bring the old path, conflicts stay out', () => {
    const status = {
      [R]: repo(R, [st('src/b.ts'), st('src/new.ts', { origPath: 'old.ts', staged: 'R', unstaged: null }), st('src/c.ts', { conflict: true }), st('src2/x.ts')]),
      [`${R}/lib/`]: repo(`${R}/lib`, [st('l.ts', { untracked: true, unstaged: null })]),
    }
    const t = gitTargets(status, [`${R}/src`, `${R}/lib/l.ts`])
    expect(t.map((x) => [x.repo, x.paths])).toEqual([[R, ['src/b.ts', 'src/new.ts', 'old.ts']], [`${R}/lib/`, ['l.ts']]])
    expect(t[0].entries).toHaveLength(2)
    expect(gitTargets(status, [`${R}/a.ts`])).toEqual([])
    // un repository annidato (voce che finisce con «/») non è un file nuovo da buttare
    expect(gitTargets({ [R]: repo(R, [st('nested/', { untracked: true, unstaged: null })]) }, [R])).toEqual([])
  })

  it('renaming selects the name without its extension', () => {
    expect([stemLength('a.test.ts', false), stemLength('.env', false), stemLength('v1.2', true)]).toEqual([6, 4, 4])
  })
})

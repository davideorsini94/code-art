import { describe, expect, it } from 'vitest'
import { folderLabel, tabTitle } from './tabs'

const folders = ['/Users/dev/app', '/Users/dev/lib/core']

describe('folderLabel', () => {
  it('uses the last segment of a subfolder', () => {
    expect(folderLabel('/Users/dev/app/src/ui', folders)).toBe('ui')
  })
  it('uses the name of a project folder', () => {
    expect(folderLabel('/Users/dev/lib/core', folders)).toBe('core')
  })
  it('ignores a trailing slash', () => {
    expect(folderLabel('/Users/dev/app/src/', folders)).toBe('src')
    expect(folderLabel('/Users/dev/app/', folders)).toBe('app')
  })
})

describe('tabTitle', () => {
  it('shows folder and branch', () => {
    expect(tabTitle({ cwd: '/Users/dev/app', branch: 'main', custom: null }, folders)).toBe('app · main')
  })
  it('shows only the folder without branch', () => {
    expect(tabTitle({ cwd: '/Users/dev/app', branch: null, custom: null }, folders)).toBe('app')
  })
  it('prefers a custom name', () => {
    expect(tabTitle({ cwd: '/Users/dev/app', branch: 'main', custom: 'server' }, folders)).toBe('server')
  })
  it('treats an empty custom name as automatic', () => {
    expect(tabTitle({ cwd: '/Users/dev/app', branch: 'dev', custom: '' }, folders)).toBe('app · dev')
  })
})

<script lang="ts">
  import Icon from '../Icon.svelte'
  import { onMount } from 'svelte'
  import { tooltip } from '../../lib/tooltip'
  import { errorText } from '../../lib/errors'
  import { gitBranches } from '../../lib/ipc'
  import { git } from '../../lib/stores/git.svelte'
  import { projectStore } from '../../lib/stores/project.svelte'
  import { repoTitle } from '../../lib/git/widget'
  import type { GitBranch } from '../../lib/types'

  // menu del widget branch con più repository: una riga per repository, i suoi branch sotto; il checkout vale solo lì
  let filter = $state('')
  let branches = $state<Record<string, GitBranch[]>>({})
  let loadError = $state<Record<string, string>>({})
  let expanded = $state<Record<string, boolean>>({})
  let input = $state<HTMLInputElement>()

  const folders = $derived(projectStore.project?.folders ?? [])
  const q = $derived(filter.trim().toLowerCase())
  const visible = (bs: GitBranch[]) => bs.filter((b) => !b.name.endsWith('/HEAD'))
  /** Locali prima dei remoti, nell'ordine di git. */
  const sorted = (bs: GitBranch[]) => [...visible(bs).filter((b) => !b.remote), ...visible(bs).filter((b) => b.remote)]
  const matches = (repo: string) => (branches[repo] ? sorted(branches[repo]).filter((b) => b.name.toLowerCase().includes(q)) : [])
  /** Con un filtro: restano i repository il cui nome o almeno un branch corrisponde. */
  const rows = $derived(git.repos.filter((r) => !q || repoTitle(r, folders).toLowerCase().includes(q) || matches(r).length > 0))
  const isOpen = (repo: string) => expanded[repo] ?? (q !== '' && matches(repo).length > 0)
  /** Branch da mostrare: tutti, o con un filtro solo quelli che corrispondono, salvo che corrisponda il nome del repository. */
  const shownOf = (repo: string) => (!q || repoTitle(repo, folders).toLowerCase().includes(q) ? sorted(branches[repo] ?? []) : matches(repo))
  /** Errori nati mentre il menu è aperto (quelli già mostrati dal pannello Git restano lì). */
  const errBefore = git.error
  const noteBefore = git.notice

  async function load(repo: string) {
    try {
      branches[repo] = await gitBranches(repo)
      delete loadError[repo]
    } catch (e) {
      loadError[repo] = errorText(e)
    }
  }

  onMount(() => {
    for (const r of git.repos) void load(r)
    input?.focus()
  })

  async function pick(repo: string, b: GitBranch) {
    if (b.current && !b.remote) return
    if (await git.checkout(repo, b.name)) await load(repo)
  }

  function create(repo: string) {
    git.reposOpen = false
    git.openPicker('create', repo)
  }

  const close = () => (git.reposOpen = false)
</script>

<div class="menu" role="dialog" aria-label="Repository" tabindex="-1" data-no-tooltip="contenitore del menu: Esc lo chiude" onkeydown={(e) => e.key === 'Escape' && close()}>
  <input bind:this={input} type="text" placeholder="Cerca repository o branch" aria-label="Cerca repository o branch" bind:value={filter} />
  {#if git.error && git.error !== errBefore}<div class="err" role="alert">{git.error}</div>{/if}
  {#if git.notice && git.notice !== noteBefore}<div class="note" role="status">{git.notice}</div>{/if}
  {#if git.busy}<div class="note" role="status">In corso: {git.busy.op} in {repoTitle(git.busy.repo, folders)}</div>{/if}
  <div class="h">Repository</div>
  <div class="rows">
    {#each rows as repo (repo)}
      {@const st = git.status[repo]}
      {@const name = repoTitle(repo, folders)}
      {@const cur = st?.branch ?? (st?.detached ? 'HEAD staccato' : '—')}
      {@const open = isOpen(repo)}
      <button
        class="row"
        class:open
        aria-label={`${name}: ${cur}`}
        aria-expanded={open}
        use:tooltip={open ? `Chiudi i branch di ${name}` : `Mostra i branch di ${name}`}
        onclick={() => (expanded[repo] = !open)}
      >
        <span class="chev" aria-hidden="true"><Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} /></span>
        <span class="rname">{name}</span>
        {#if st && (st.ahead > 0 || st.behind > 0)}
          <span class="ab"><Icon name="arrowUp" size={11} />{st.ahead} <Icon name="arrowDown" size={11} />{st.behind}</span>
        {/if}
        <span class="cur">{cur}</span>
      </button>
      {#if open}
        {#if loadError[repo]}<div class="err">{loadError[repo]}</div>{/if}
        <ul class="branches" aria-label={`Branch di ${name}`}>
          {#each shownOf(repo) as b (`${b.remote}:${b.name}`)}
            {@const here = b.current && !b.remote}
            <li>
              <button
                class="br"
                class:here
                disabled={git.busy !== null && !here}
                use:tooltip={here ? 'Branch corrente' : b.remote ? `Crea in ${name} un branch locale che segue questo` : `Passa a questo branch solo in ${name}`}
                onclick={() => void pick(repo, b)}
              >
                <span class="mark">{#if here}<Icon name="check" size={12} />{/if}</span>
                <span class="bname">{b.name}</span>
                {#if b.remote}<span class="tag">remoto</span>{/if}
              </button>
            </li>
          {/each}
          {#if !branches[repo] && !loadError[repo]}<li class="empty">Carico i branch…</li>{/if}
          <li><button class="br new" use:tooltip={`Crea un nuovo branch in ${name}`} onclick={() => create(repo)}><span class="mark" aria-hidden="true"></span>Nuovo branch…</button></li>
        </ul>
      {/if}
    {/each}
    {#if rows.length === 0}<div class="empty">Nessun repository o branch corrisponde</div>{/if}
  </div>
</div>

<style>
  .menu { width: 320px; max-height: min(520px, calc(100vh - 80px)); display: flex; flex-direction: column; gap: 4px; padding: 6px; border-radius: 10px; background: var(--surface-pop); border: 1px solid var(--edge); box-shadow: var(--panel-shadow); font-size: 12.5px; color: var(--txt); }
  input { font: inherit; color: inherit; padding: 6px 8px; border-radius: 6px; border: 1px solid var(--edge-soft); background: var(--well); outline: none; }
  input:focus { border-color: var(--accent-line); }
  .h { padding: 4px 8px 2px; font-size: 11px; color: var(--faint); }
  .rows { overflow-y: auto; min-height: 0; display: flex; flex-direction: column; }
  .row { display: flex; align-items: center; gap: 6px; padding: 6px 8px; border: 0; border-radius: 6px; background: none; color: var(--txt); font: inherit; text-align: left; cursor: default; }
  .row:hover { background: var(--glass2); }
  .row.open { background: var(--accent-soft); }
  .chev { display: inline-flex; width: 12px; color: var(--dim); }
  .rname { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
  .cur, .bname { font-family: ui-monospace, Menlo, monospace; font-size: 11.5px; }
  .cur { flex: none; max-width: 45%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dim); }
  .ab { display: inline-flex; align-items: center; gap: 1px; font-size: 11px; color: var(--dim); font-variant-numeric: tabular-nums; }
  .branches { list-style: none; margin: 2px 0 4px 14px; padding: 0 0 0 8px; border-left: 1px solid var(--edge-soft); }
  .br { width: 100%; display: flex; align-items: center; gap: 6px; padding: 4px 6px; border: 0; border-radius: 5px; background: none; color: var(--dim); font: inherit; text-align: left; cursor: default; }
  .br:hover:not(:disabled) { background: var(--glass2); color: var(--txt); }
  .br:disabled { opacity: 0.5; }
  .br.here { color: var(--txt); }
  .br.new { color: var(--accent); }
  .mark { display: inline-flex; width: 12px; color: var(--work); }
  .bname { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .tag { font-size: 10.5px; color: var(--faint); }
  .err { color: var(--err); padding: 4px 8px; border-radius: 6px; background: var(--err-soft); white-space: pre-wrap; }
  .note { color: var(--wait); padding: 2px 8px; }
  .empty { padding: 6px 8px; color: var(--faint); }
</style>

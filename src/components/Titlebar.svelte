<script lang="ts">
  import { overlay } from '../lib/browser/overlay.svelte'
  import Icon from './Icon.svelte'
  import { projectStore } from '../lib/stores/project.svelte'
  import { conversations } from '../lib/stores/conversations.svelte'
  import { activeLabel, waitingLabel } from '../lib/conv/order'
  import { palette } from '../lib/palette/state.svelte'
  import { hooks } from '../lib/palette/search'
  import { onMount } from 'svelte'
  import { tooltip } from '../lib/tooltip'
  import { errorText } from '../lib/errors'
  import { git } from '../lib/stores/git.svelte'
  import { ssh } from '../lib/stores/ssh.svelte'
  import { editor } from '../lib/stores/editor.svelte'
  import BranchPicker from './git/BranchPicker.svelte'
  import RepoBranches from './git/RepoBranches.svelte'
  import { github } from '../lib/stores/github.svelte'
  import { projectPickAndOpen } from '../lib/ipc'
  import { branchLabel, initials, tintOf } from '../lib/git/widget'

  let editing = $state(false)
  let draft = $state('')
  let renameError = $state<string | null>(null)
  let errorTimer: ReturnType<typeof setTimeout> | undefined

  let projMenu = $state(false)
  let branchEl = $state<HTMLButtonElement>()
  /** I menu del branch si aprono sotto il widget branch. */
  const popLeft = $derived(git.reposOpen || git.picker ? Math.max(8, branchEl?.getBoundingClientRect().left ?? 90) : 90)
  const label = $derived(branchLabel(git.repos, git.status, projectStore.branch))
  const multi = $derived(git.repos.length > 1)

  function startEdit() {
    projMenu = false
    if (!projectStore.project) return
    draft = projectStore.project.name
    editing = true
  }

  async function commit() {
    if (!editing) return
    editing = false
    const name = draft.trim()
    if (!name || name === projectStore.project?.name) return
    clearTimeout(errorTimer)
    renameError = null
    try {
      await projectStore.rename(name)
    } catch (e) {
      renameError = `Impossibile rinominare: ${errorText(e)}`
      errorTimer = setTimeout(() => (renameError = null), 5000)
    }
  }

  function openPicker() {
    void git.openBranchWidget(projectStore.branchRepo)
  }

  // con più repository nel progetto il branch in barra è quello del file aperto
  $effect(() => projectStore.setActiveFile(editor.activeTab?.path ?? null))

  onMount(() => {
    hooks.renameProject = startEdit
  })

  // il widget branch deve sapere quanti repository ci sono (il pannello Git li carica solo quando lo apri)
  $effect(() => {
    if (projectStore.project && projectStore.untrusted.length === 0) void git.ensure()
  })

  function focusSelect(node: HTMLInputElement) {
    node.focus()
    node.select()
  }
</script>

<header class="bar" data-tauri-drag-region>
  <div class="traffic-space" data-tauri-drag-region></div>
  {#if editing}
    <input
      class="rename"
      aria-label="Nome del progetto"
      bind:value={draft}
      use:focusSelect
      onblur={commit}
      onkeydown={(e) => {
        if (e.key === 'Enter') void commit()
        else if (e.key === 'Escape') editing = false
      }}
    />
  {:else if projectStore.project}
    {@const name = projectStore.project.name}
    <button
      class="w proj"
      aria-label={`Progetto ${name}`}
      aria-haspopup="menu"
      aria-expanded={projMenu}
      use:tooltip={'Progetto: clic per il menu, doppio clic per rinominare'}
      onclick={(e) => (e.detail >= 2 ? startEdit() : (projMenu = !projMenu))}
      ondblclick={() => !editing && startEdit()}
    >
      <span class="av t-{tintOf(name)}" aria-hidden="true">{initials(name)}</span>
      <span class="name">{name}</span>
      <Icon name="chevronDown" size={12} />
    </button>
  {:else}
    <div class="proj-plain" data-tauri-drag-region>Code Art</div>
  {/if}
  {#if renameError}<span class="err" role="alert">{renameError}</span>{/if}
  {#if label}
    <button bind:this={branchEl} class="w branch" aria-expanded={git.reposOpen || !!git.picker} aria-label={`Branch: ${label}`} use:tooltip={multi ? 'Branch dei repository del progetto' : 'Cambia branch'} onclick={openPicker}>
      <Icon name="branch" size={13} /><span class="name">{label}</span><Icon name="chevronDown" size={12} />
    </button>
  {/if}
  <div class="fill" data-tauri-drag-region></div>
  {#if ssh.connected.length > 0}
    <span class="srv" use:tooltip={`Connesso a: ${ssh.connected.map((c) => c.name).join(', ')}`}><Icon name="server" size={13} /> {ssh.connected[0].name}{ssh.connected.length > 1 ? ` +${ssh.connected.length - 1}` : ''}</span>
  {/if}
  {#if conversations.active > 0}
    <div class="active" data-tauri-drag-region>{activeLabel(conversations.active)}</div>
  {/if}
  {#if conversations.waiting > 0}
    <span class="chip" use:tooltip={'Conversazioni che aspettano una tua risposta'}><span class="dot"></span>{waitingLabel(conversations.waiting)}</span>
  {/if}
  {#if projectStore.project}
    <button class="ic" aria-label="Cerca" use:tooltip={{ text: 'Cerca file, conversazioni e comandi', shortcut: '⌘K' }} onclick={() => palette.show('all')}><Icon name="search" size={15} /></button>
  {/if}
</header>
{#if git.reposOpen}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div use:overlay class="backdrop" data-no-tooltip="copertura invisibile: un clic fuori chiude il menu" onpointerdown={() => (git.reposOpen = false)}></div>
  <div class="pop" style:left="{popLeft}px"><RepoBranches /></div>
{/if}
{#if projMenu}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div use:overlay class="backdrop" data-no-tooltip="copertura invisibile: un clic fuori chiude il menu" onpointerdown={() => (projMenu = false)}></div>
  <!-- svelte-ignore a11y_interactive_supports_focus -->
  <div class="menu glass-strong" role="menu" aria-label="Progetto" data-no-tooltip="contenitore del menu: Esc lo chiude" onkeydown={(e) => e.key === 'Escape' && (projMenu = false)}>
    <button role="menuitem" use:tooltip={'Cambia il nome del progetto'} onclick={startEdit}>Rinomina progetto</button>
    <button role="menuitem" use:tooltip={{ text: 'Apri un\'altra cartella come progetto', shortcut: '⌘O' }} onclick={() => { projMenu = false; void projectPickAndOpen() }}>Apri cartella…</button>
    <button role="menuitem" use:tooltip={'Scegli un tuo repository GitHub da clonare e aprire'} onclick={() => { projMenu = false; github.cloneOpen = true }}>Clona da GitHub…</button>
  </div>
{/if}
{#if git.picker}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div use:overlay class="backdrop" data-no-tooltip="copertura invisibile: un clic fuori chiude il selettore" onpointerdown={() => git.closePicker()}></div>
  <div class="pop" style:left="{popLeft}px">
    {#key `${git.picker.repo}:${git.picker.mode}`}
      <BranchPicker repo={git.picker.repo} mode={git.picker.mode} onclose={() => git.closePicker()} />
    {/key}
  </div>
{/if}

<style>
  /* barra principale come IntelliJ: widget progetto e branch a sinistra, stato e ricerca a destra */
  .bar {
    display: flex;
    align-items: center;
    gap: 4px;
    height: 38px;
    padding: 0 10px;
    background: var(--bg-top);
    border-bottom: 1px solid var(--edge-soft);
  }
  .traffic-space { width: 70px; flex: none; height: 100%; }
  .fill { flex: 1; align-self: stretch; }
  .w {
    display: inline-flex; align-items: center; gap: 6px; min-width: 0; padding: 4px 8px;
    border: 0; border-radius: 6px; background: none; color: var(--txt); font: inherit; font-size: 12.5px; cursor: pointer;
  }
  .w:hover, .w[aria-expanded='true'] { background: var(--glass); }
  /* sopra la copertura del menu: il secondo clic di un doppio clic arriva ancora al widget (rinomina) */
  .w.proj[aria-expanded='true'] { position: relative; z-index: 42; }
  .w :global(svg) { flex: none; }
  .w.proj { font-weight: 650; }
  .w.branch { color: var(--dim); }
  .w.branch:hover { color: var(--txt); }
  .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 220px; }
  .proj-plain { font-size: 13px; font-weight: 650; }
  .av { flex: none; width: 18px; height: 18px; border-radius: 4px; display: grid; place-items: center; font-size: 9.5px; font-weight: 700; letter-spacing: 0.02em; }
  .t-accent { background: var(--accent-soft); color: var(--accent); }
  .t-work { background: var(--work-soft); color: var(--work); }
  .t-wait { background: var(--wait-mid); color: var(--wait); }
  .t-err { background: var(--err-mid); color: var(--err); }
  .rename {
    font: inherit;
    font-size: 13px;
    font-weight: 650;
    color: inherit;
    width: 200px;
    padding: 2px 6px;
    border-radius: 6px;
    border: 1px solid var(--edge-soft);
    background: var(--glass);
    outline: none;
  }
  .err { font-size: 12px; color: var(--err); }
  .ic { display: inline-grid; place-items: center; width: 28px; height: 28px; border: 0; border-radius: 6px; background: none; color: var(--dim); cursor: pointer; }
  .ic:hover { background: var(--glass); color: var(--txt); }
  .backdrop { position: fixed; inset: 0; z-index: 40; background: none; }
  .pop { position: fixed; top: 40px; left: 90px; z-index: 41; }
  .menu { position: fixed; top: 40px; left: 84px; z-index: 41; min-width: 200px; padding: 4px; display: flex; flex-direction: column; }
  .menu button { text-align: left; background: none; border: 0; color: var(--txt); padding: 6px 10px; border-radius: 6px; font: inherit; font-size: 12.5px; cursor: default; }
  .menu button:hover { background: var(--glass2); }
  .srv { display: inline-flex; align-items: center; gap: 4px; padding: 0 6px; font-size: 12px; color: var(--faint); white-space: nowrap; max-width: 200px; overflow: hidden; text-overflow: ellipsis; }
  .active { padding: 0 6px; font-size: 12px; color: var(--faint); white-space: nowrap; }
  .chip {
    display: inline-flex; align-items: center; gap: 7px; padding: 3px 10px; margin: 0 4px; border-radius: 999px;
    background: var(--glass); border: 1px solid var(--edge-soft); font-size: 12px; white-space: nowrap;
  }
  .chip .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--wait); box-shadow: 0 0 10px var(--wait); }
</style>

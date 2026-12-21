<script lang="ts">
  import Icon from './Icon.svelte'
  import { openExternal } from '../lib/external'
  import { overlay } from '../lib/browser/overlay.svelte'
  import { tooltip } from '../lib/tooltip'
  import { REMOTE_LABEL } from '../lib/conv/remote'
  import { remote } from '../lib/stores/remote.svelte'
  import { chat } from '../lib/stores/chat.svelte'

  /** Remote Control della conversazione (`/remote-control`): stato, link su claude.ai, spegnimento. */
  let { sessionId }: { sessionId: string } = $props()

  const view = $derived(remote.states[sessionId])
  let open = $state(false)
  let root = $state<HTMLElement>()

  function act(f: () => void) {
    open = false
    f()
  }

  $effect(() => {
    if (!open) return
    const key = (e: KeyboardEvent) => e.key === 'Escape' && (open = false)
    const down = (e: PointerEvent) => !root?.contains(e.target as Node) && (open = false)
    window.addEventListener('keydown', key)
    window.addEventListener('pointerdown', down)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('pointerdown', down)
    }
  })
</script>

{#if view}
  <span class="wrap" bind:this={root}>
    <button class="btn {view.state}" aria-haspopup="menu" aria-expanded={open} aria-label="Remote Control: {REMOTE_LABEL[view.state]}"
      use:tooltip={`Remote Control ${REMOTE_LABEL[view.state]}: la conversazione è raggiungibile da claude.ai e dall'app Claude finché il suo processo resta attivo`}
      onclick={() => (open = !open)}>
      <span class="dot" aria-hidden="true"></span>Remote
    </button>
    {#if open}
      <div use:overlay class="menu glass-strong" role="menu" aria-label="Remote Control">
        <button role="menuitem" aria-disabled={!view.url} use:tooltip={view.url ? 'Apri la conversazione su claude.ai nel browser' : 'Link non ancora pronto'}
          onclick={() => view.url && act(() => openExternal(view.url!))}><Icon name="external" size={12} /> Apri su claude.ai</button>
        <button role="menuitem" aria-disabled={!view.url} use:tooltip={view.url ? 'Copia il link della conversazione' : 'Link non ancora pronto'}
          onclick={() => view.url && act(() => void navigator.clipboard.writeText(view.url!).catch(() => chat.addNotice(sessionId, 'Link non copiato negli appunti')))}>Copia link</button>
        <button role="menuitem" aria-disabled={view.state === 'disconnecting'} use:tooltip={'Spegne Remote Control per questa conversazione'}
          onclick={() => view.state !== 'disconnecting' && act(() => void remote.set(sessionId, false))}>Disattiva</button>
      </div>
    {/if}
  </span>
{/if}

<style>
  .wrap { position: relative; flex: none; }
  .btn { display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; font-weight: 500; padding: 3px 9px; border-radius: 8px; border: 1px solid var(--edge-soft); background: var(--well); color: var(--dim); letter-spacing: 0; }
  .btn:hover, .btn[aria-expanded='true'] { color: var(--txt); }
  .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--wait); }
  .connected .dot { background: var(--work); box-shadow: 0 0 8px var(--work); }
  .disconnected .dot, .disconnecting .dot { background: var(--err); }
  .menu { position: absolute; right: 0; top: calc(100% + 4px); z-index: 90; min-width: 180px; padding: 4px; display: flex; flex-direction: column; }
  .menu button { display: flex; align-items: center; gap: 7px; text-align: left; background: none; border: 0; color: var(--txt); padding: 6px 10px; border-radius: 6px; font-size: 12.5px; font-weight: 400; cursor: default; }
  .menu button:hover:not([aria-disabled='true']) { background: var(--glass2); }
  .menu button[aria-disabled='true'] { opacity: 0.4; }
</style>

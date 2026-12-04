<script lang="ts">
  import Icon from './Icon.svelte'
  import { browser } from '../lib/stores/browser.svelte'
  import { editor } from '../lib/stores/editor.svelte'
  import { openExternal } from '../lib/external'
  import { overlay } from '../lib/browser/overlay.svelte'
  import { tooltip } from '../lib/tooltip'
  import { conversationArtifacts, type Artifact } from '../lib/conv/artifacts'
  import type { ChatItem } from '../lib/types'

  /** Artifact di claude.ai citati nella conversazione, da aprire al volo nel browser interno. */
  let { items }: { items: ChatItem[] } = $props()

  const list = $derived(conversationArtifacts(items))
  /** Titolo della pagina se l'artifact è aperto in una scheda del browser interno (senza il «| Claude» finale). */
  function tabTitle(a: Artifact): string | null {
    const t = editor.tabs.find((x) => x.browser?.url?.startsWith(a.url))?.browser?.title
    const clean = t?.replace(/\s*[|·–—-]\s*Claude\s*$/, '').trim()
    return clean && clean !== 'Claude' ? clean : null
  }
  let open = $state(false)
  let root = $state<HTMLElement>()

  function pick(e: MouseEvent, a: Artifact) {
    open = false
    if (e.metaKey) openExternal(a.url)
    else void browser.reveal(a.url).catch(() => openExternal(a.url))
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

{#if list.length}
  <span class="wrap" bind:this={root}>
    <button
      class="btn"
      aria-label="Artifact della conversazione: {list.length}"
      aria-haspopup="menu"
      aria-expanded={open}
      use:tooltip={'Artifact pubblicati in questa conversazione'}
      onclick={() => (open = !open)}
    >
      <Icon name="box" size={12} /> Artifact <span class="n">{list.length}</span>
    </button>
    {#if open}
      <div use:overlay class="menu glass-strong" role="menu" aria-label="Artifact della conversazione">
        {#each list as a (a.id)}
          {@const title = a.title ?? tabTitle(a)}
          <button role="menuitem" use:tooltip={'Apri nel browser interno (⌘-clic: browser di sistema)'} onclick={(e) => pick(e, a)}>
            <span class="t" class:none={!title}>{title ?? 'Senza titolo'}</span>
            <span class="id">{a.id.slice(0, 8)}</span>
          </button>
        {/each}
      </div>
    {/if}
  </span>
{/if}

<style>
  .wrap { position: relative; flex: none; margin-left: auto; }
  .btn { display: inline-flex; align-items: center; gap: 5px; font-size: 11.5px; font-weight: 500; padding: 3px 9px; border-radius: 8px; border: 1px solid var(--edge-soft); background: var(--well); color: var(--dim); letter-spacing: 0; }
  .btn:hover, .btn[aria-expanded='true'] { color: var(--txt); }
  .n { color: var(--faint); }
  .menu { position: absolute; right: 0; top: calc(100% + 4px); z-index: 90; min-width: 220px; max-width: 340px; max-height: 320px; overflow-y: auto; padding: 4px; display: flex; flex-direction: column; }
  .menu button { display: flex; align-items: baseline; gap: 10px; text-align: left; background: none; border: 0; color: var(--txt); padding: 6px 10px; border-radius: 6px; font-size: 12.5px; font-weight: 400; cursor: default; }
  .menu button:hover { background: var(--glass2); }
  .t { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .t.none { color: var(--faint); font-style: italic; }
  .id { flex: none; font: 10.5px ui-monospace, 'SF Mono', monospace; color: var(--faint); }
</style>

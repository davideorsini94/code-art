<script lang="ts">
  import { onMount } from 'svelte'
  import Icon from './Icon.svelte'
  import { tooltip } from '../lib/tooltip'
  import { agentMeta, agentName, agentStatusLabel, agentStep } from '../lib/conv/agents'
  import type { AgentTask } from '../lib/conv/reduce'
  import type { ChatItem } from '../lib/types'

  /** Gli agenti lanciati da Claude e cosa stanno facendo, una riga ciascuno; sparisce quando hanno finito tutti. */
  let { tasks, items }: { tasks: AgentTask[]; items: ChatItem[] } = $props()
  let open = $state(true)
  let now = $state(Date.now())
  onMount(() => {
    const t = setInterval(() => (now = Date.now()), 1000)
    return () => clearInterval(t)
  })

  const running = $derived(tasks.filter((t) => t.status === 'running').length)
  const rows = $derived(
    tasks.map((t) => {
      const step = agentStep(t, items)
      const meta = agentMeta(t, now)
      const name = agentName(t)
      const kind = t.agentType && t.agentType !== name ? t.agentType : ''
      const tip = [name, kind, t.background ? 'in background' : '', agentStatusLabel(t.status), step, meta].filter(Boolean).join(' · ')
      return { t, step, meta, name, kind, tip }
    }),
  )
  const head = $derived(`${running} ${running === 1 ? 'agente' : 'agenti'} in esecuzione`)
</script>

{#if tasks.length > 0}
  <div class="strip" role="region" aria-label="Agenti in esecuzione">
    <button class="head" aria-expanded={open} use:tooltip={`${open ? 'Comprimi' : 'Espandi'} gli agenti`} onclick={() => (open = !open)}>
      <span class="pulse" aria-hidden="true"></span>
      <span class="count">{head}</span>
      {#if !open && rows[0]}<span class="peek">{rows.find((r) => r.t.status === 'running')?.name ?? ''}</span>{/if}
      <span class="caret"><Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} /></span>
    </button>
    {#if open}
      <ul>
        {#each rows as r (r.t.id)}
          <li class={r.t.status === 'running' ? 'running' : r.t.status === 'completed' ? 'done' : 'failed'} use:tooltip={r.tip} aria-label={r.tip}>
            <span class="mk" aria-hidden="true">
              {#if r.t.status === 'running'}<span class="spin"></span>
              {:else if r.t.status === 'completed'}<Icon name="circleCheck" size={12} />
              {:else}<Icon name="x" size={12} />{/if}
            </span>
            <span class="name">{r.name}</span>
            {#if r.kind}<span class="kind">{r.kind}</span>{/if}
            {#if r.t.background}<span class="kind">background</span>{/if}
            <span class="step">{r.step}</span>
            {#if r.meta}<span class="meta">{r.meta}</span>{/if}
          </li>
        {/each}
      </ul>
    {/if}
  </div>
{/if}

<style>
  .strip { border: 1px solid var(--edge-soft); background: var(--well); border-radius: 11px; padding: 4px 10px; }
  .head { display: flex; width: 100%; gap: 8px; align-items: center; background: none; border: 0; color: var(--dim); font: inherit; font-size: 11.5px; cursor: pointer; padding: 3px 0; text-align: left; }
  .count { flex: none; color: var(--work); font-weight: 600; }
  .peek { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .caret { display: inline-flex; margin-left: auto; }
  .pulse { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--work); }
  ul { list-style: none; padding: 2px 0 4px; max-height: 132px; overflow: auto; }
  li { display: flex; align-items: center; gap: 7px; min-width: 0; font-size: 11.5px; color: var(--dim); padding: 2px 0; white-space: nowrap; }
  .mk { flex: none; display: inline-flex; width: 12px; justify-content: center; color: var(--work); }
  li.failed .mk { color: var(--err); }
  li.done, li.failed { color: var(--faint); }
  .name { flex: 0 1 auto; min-width: 3em; max-width: 45%; overflow: hidden; text-overflow: ellipsis; color: var(--txt); font-weight: 550; }
  li.done .name, li.failed .name { color: var(--faint); }
  .kind { flex: none; font-size: 10.5px; color: var(--faint); border: 1px solid var(--edge-soft); border-radius: 6px; padding: 0 5px; }
  .step { flex: 1 1 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--faint); font-style: italic; }
  .meta { flex: none; color: var(--faint); font-variant-numeric: tabular-nums; }
  .spin { width: 8px; height: 8px; border-radius: 50%; border: 1.5px solid var(--work); border-right-color: transparent; }
  @media (prefers-reduced-motion: no-preference) {
    .spin { animation: spin 0.9s linear infinite; }
    .pulse { animation: pulse 1.4s ease-in-out infinite; }
  }
  @keyframes spin { to { transform: rotate(360deg); } }
  @keyframes pulse { 0%, 100% { opacity: 0.35; } 50% { opacity: 1; } }
</style>

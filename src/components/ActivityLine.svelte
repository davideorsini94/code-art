<script lang="ts">
  import { currentActivity } from '../lib/conv/activity'
  import type { ChatItem } from '../lib/types'

  /** Una sola riga, mentre Claude lavora: cosa sta facendo e l'ultimo pensiero o argomento, senza andare a capo. */
  let { items }: { items: ChatItem[] } = $props()
  const act = $derived(currentActivity(items))
</script>

<div class="act" role="status" aria-live="polite" aria-label="{act.label}{act.detail ? `: ${act.detail}` : ''}">
  <span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>
  <span class="label">{act.label}</span>
  {#if act.detail}<span class="detail">{act.detail}</span>{/if}
</div>

<style>
  .act {
    display: flex; align-items: center; gap: 8px; min-width: 0; padding: 4px 10px; height: 24px;
    font-size: 12px; color: var(--dim); white-space: nowrap; overflow: hidden;
  }
  .label { flex: none; color: var(--work); font-weight: 600; }
  .detail { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--faint); font-style: italic; }
  .dots { flex: none; display: inline-flex; gap: 3px; }
  .dots i { width: 5px; height: 5px; border-radius: 50%; background: var(--work); opacity: 0.35; }
  @media (prefers-reduced-motion: no-preference) {
    .dots i { animation: blink 1.2s ease-in-out infinite; }
    .dots i:nth-child(2) { animation-delay: 0.2s; }
    .dots i:nth-child(3) { animation-delay: 0.4s; }
    .label {
      background: linear-gradient(90deg, var(--work) 0%, var(--txt) 50%, var(--work) 100%) 0 0 / 200% 100%;
      -webkit-background-clip: text; background-clip: text; color: transparent;
      animation: shine 2.4s linear infinite;
    }
  }
  @keyframes blink { 0%, 100% { opacity: 0.35; transform: translateY(0); } 40% { opacity: 1; transform: translateY(-2px); } }
  @keyframes shine { to { background-position: -200% 0; } }
</style>

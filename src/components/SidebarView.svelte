<script lang="ts">
  import FileTree from './FileTree.svelte'
  import SearchPanel from './SearchPanel.svelte'
  import SshPanel from './ssh/SshPanel.svelte'
  import ConvList from './ConvList.svelte'
  import SettingsPanel from './SettingsPanel.svelte'
  import UsageFooter from './UsageFooter.svelte'
  import { sidebar } from '../lib/stores/sidebar.svelte'
  import { conversations } from '../lib/stores/conversations.svelte'

  const TITLES: Record<string, string> = {
    files: 'Esplora', search: 'Cerca', git: 'Git', convs: 'Conversazioni', ssh: 'Server SSH', db: 'Database', settings: 'Impostazioni',
  }
</script>

<!-- la vista cambia; i limiti d'utilizzo restano sempre in fondo alla colonna -->
<div class="side">
<!-- intestazione come le finestre strumenti di IntelliJ: titolo della vista e una linea sotto -->
<header class="tw-head"><h2>{TITLES[sidebar.view] ?? 'Git'}</h2></header>
<div class="view">

{#if sidebar.view === 'files'}
  <FileTree />
{:else if sidebar.view === 'search'}
  <SearchPanel />
{:else if sidebar.view === 'ssh'}
  <SshPanel />
{:else if sidebar.view === 'convs'}
  <ConvList />
{:else if sidebar.view === 'settings'}
  <SettingsPanel />
{:else if sidebar.view === 'db'}
  {#await import('./db/DbPanel.svelte') then m}
    <m.default />
  {:catch}
    <p class="empty">Vista Database non caricata</p>
  {/await}
{:else}
  {#await import('./git/GitPanel.svelte') then m}
    <m.default />
  {:catch}
    <p class="empty">Vista Git non caricata</p>
  {/await}
{/if}
</div>
<UsageFooter sessionId={conversations.activeId} />
</div>

<style>
  .side { display: flex; flex-direction: column; height: 100%; min-height: 0; }
  .tw-head { flex: none; height: 32px; display: flex; align-items: center; padding: 0 12px; border-bottom: 1px solid var(--edge-soft); }
  .tw-head h2 { margin: 0; font-size: 12.5px; font-weight: 650; color: var(--txt); }
  .view { flex: 1; min-height: 0; display: flex; flex-direction: column; padding: 6px 8px 0; }
  .view > :global(:first-child) { flex: 1; min-height: 0; }
  .empty { margin: 0; padding: 16px; color: var(--faint); font-size: 13px; text-align: center; }
</style>

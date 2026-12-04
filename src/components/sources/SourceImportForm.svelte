<svelte:options immutable={true} />

<!--
  Importing a file as a new source, or as a new revision of one the user owns. The upload makes an ordinary source
  revision; the ingest worker reads it. Used by an analysis's Add Source and by the Sources page.
-->
<script lang="ts">
  import { base } from '$app/paths';
  import { Button } from '@nasa-jpl/stellar-svelte';
  import { createEventDispatcher, onMount } from 'svelte';
  import type { SourceAdapterDescriptor } from '../../types/analysis';
  import type { User, UserId } from '../../types/app';
  import { getAvailableAdapters } from '../../utilities/analysis';
  import effects from '../../utilities/effects';
  import {
    describeCsv,
    isCsvFile,
    parseCsvHead,
    type GenericCsvConfig,
    type GenericCsvPreview,
    type GenericRole,
    type GenericValueType,
  } from '../../utilities/genericImport';

  /** The sources a new revision can go into: those the user may import into (see CREATE_SOURCE_REVISION). */
  export let importableSources: { id: number; name: string; owner: UserId | null }[] = [];
  /** Preselects a source to import a new revision of. */
  export let sourceId: number | null = null;
  /** Shows "Add it to this analysis" (on by default). */
  export let offerAdd: boolean = false;
  export let user: User | null;

  const dispatch = createEventDispatcher<{
    imported: {
      adapter: string;
      adapterConfig: GenericCsvConfig | null;
      add: boolean;
      file: File;
      owner: UserId | null;
      revisionId: number;
      sourceId: number;
    };
  }>();

  let adapters: SourceAdapterDescriptor[] = [];
  let adaptersLoaded: boolean = false;
  let file: File | null = null;
  let fileInput: HTMLInputElement;
  let importInto: 'new' | number = sourceId ?? 'new';
  let newSourceName: string = '';
  let adapter: string = 'auto';
  let addWhenImported: boolean = true;
  let importing: boolean = false;
  let imported: string = '';
  /** A CSV's first rows and what the generic adapter makes of them; the choices made here become its config. */
  let csvRecords: string[][] | null = null;
  let csvConfig: GenericCsvConfig = {};
  let preview: GenericCsvPreview | null = null;

  const ACTIVITY_ROLES: { label: string; role: GenericRole }[] = [
    { label: 'Start', role: 'start' },
    { label: 'End', role: 'end' },
    { label: 'Duration', role: 'duration' },
    { label: 'Type', role: 'type' },
    { label: 'Name', role: 'name' },
    { label: 'ID', role: 'id' },
    { label: 'Category', role: 'category' },
  ];
  const EXAMPLES = [
    { file: 'synthetic-activities.csv', label: 'activities CSV' },
    { file: 'synthetic-resources.csv', label: 'resources CSV' },
    { file: 'synthetic-mission-data.json', label: 'activities and resources JSON' },
    { file: 'synthetic-raven-style-resources.csv', label: 'RAVEN-style CSV' },
  ];

  /** The name filled in from the file, replaced when another file is chosen unless the user edited it. */
  let suggestedName: string = '';

  // Only the generic CSV adapter reads this preview's config.
  $: preview =
    csvRecords && (adapter === 'auto' || adapter === 'generic_csv') ? describeCsv(csvRecords, csvConfig) : null;

  onMount(async () => {
    adapters = getAvailableAdapters(await effects.getSourceAdapters(user));
    adaptersLoaded = true;
  });

  async function onFile(event: Event) {
    const chosen = (event.currentTarget as HTMLInputElement).files?.[0] ?? null;
    file = chosen;
    imported = '';
    csvRecords = null;
    csvConfig = {};
    if (chosen && (!newSourceName || newSourceName === suggestedName)) {
      newSourceName = suggestedName = chosen.name.replace(/(\.[a-z0-9]+)+$/i, '');
    }
    if (chosen && isCsvFile(chosen.name)) {
      const head = 256 * 1024;
      const text = await chosen.slice(0, head).text();
      // Another file may have been chosen while this one was read.
      if (file === chosen) {
        csvRecords = parseCsvHead(text, 200, chosen.size > head).records;
      }
    }
  }

  function setRole(role: GenericRole, column: string) {
    csvConfig = { ...csvConfig, columns: { ...csvConfig.columns, [role]: column || undefined } };
  }

  function setMode(mode: string) {
    csvConfig = { ...csvConfig, mode: mode === 'activities' || mode === 'resources' ? mode : undefined };
  }

  function setResource(key: string, field: 'interpolation' | 'type' | 'units', value: string) {
    const resource = { ...csvConfig.resources?.[key], [field]: value || undefined };
    csvConfig = { ...csvConfig, resources: { ...csvConfig.resources, [key]: resource } };
  }

  /** Only what was chosen here: the adapter's defaults cover the rest, and the revision records exactly this. */
  function adapterConfig(): GenericCsvConfig | null {
    const prune = <T extends object>(o: T | undefined) =>
      Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => v !== undefined && v !== '')) as T;
    const resources = Object.fromEntries(
      Object.entries(csvConfig.resources ?? {})
        .map(([key, r]) => [key, prune(r)])
        .filter(([, r]) => Object.keys(r).length),
    );
    const config = prune({
      ...csvConfig,
      columns: Object.keys(prune(csvConfig.columns)).length ? prune(csvConfig.columns) : undefined,
      resources: Object.keys(resources).length ? resources : undefined,
    });
    return preview && Object.keys(config).length ? config : null;
  }

  const numeric = (type: GenericValueType) => type === 'real' || type === 'integer';

  async function importFile() {
    if (!file) {
      return;
    }
    importing = true;
    const config = adapterConfig();
    const result = await effects.importSourceRevision(
      file,
      importInto === 'new'
        ? { sourceName: newSourceName.trim() || file.name }
        : { owner: importableSources.find(({ id }) => id === importInto)?.owner ?? null, sourceId: importInto },
      adapter,
      user,
      {},
      config,
    );
    importing = false;
    if (result !== null) {
      const add = offerAdd && addWhenImported;
      imported = `Importing ${file.name}. ${add ? 'It is added to this analysis' : 'It is usable'} once the import finishes.`;
      dispatch('imported', { adapter, adapterConfig: config, add, file, ...result });
      file = null;
      fileInput.value = '';
      newSourceName = suggestedName = '';
      csvRecords = null;
      csvConfig = {};
    }
  }
</script>

<form class="flex flex-col gap-3" on:submit|preventDefault={importFile}>
  <label class="field">
    <span>File</span>
    <input bind:this={fileInput} type="file" class="st-input" aria-label="File to import" on:change={onFile} />
  </label>
  <label class="field">
    <span>Import as</span>
    <select bind:value={importInto} class="st-select" aria-label="Import as">
      <option value="new">A new source</option>
      {#each importableSources as source (source.id)}
        <option value={source.id}>A new revision of {source.name}</option>
      {/each}
    </select>
  </label>
  {#if importInto === 'new'}
    <label class="field">
      <span>Source name</span>
      <input bind:value={newSourceName} class="st-input" aria-label="Source name" />
    </label>
  {/if}
  <label class="field">
    <span>Format</span>
    <select bind:value={adapter} class="st-select" aria-label="Format">
      <option value="auto">Detect from the file</option>
      {#each adapters as descriptor (descriptor.id)}
        <option value={descriptor.id}>
          {descriptor.display_name} ({descriptor.extensions.join(', ')})
        </option>
      {/each}
    </select>
  </label>
  {#if preview}
    <fieldset class="preview" aria-label="CSV preview">
      <div class="flex flex-wrap items-center gap-2">
        <span class="font-medium">Read as</span>
        <select
          class="st-select"
          aria-label="Read as"
          value={csvConfig.mode ?? ''}
          on:change={e => setMode(e.currentTarget.value)}
        >
          <option value="">Detect ({preview.mode ?? 'not recognized'})</option>
          <option value="activities">Activities: one per row</option>
          <option value="resources">Resources: samples over time</option>
        </select>
        <span class="text-muted-foreground">
          {preview.header.length} columns, {preview.rows.length}{csvRecords && preview.rows.length >= 200 ? '+' : ''} rows
          shown
        </span>
      </div>
      {#if preview.mode === 'resources' || (!preview.mode && csvConfig.mode !== 'activities')}
        <label class="role">
          <span>Time</span>
          <select
            class="st-select"
            aria-label="Time column"
            value={preview.roles.time ?? ''}
            on:change={e => setRole('time', e.currentTarget.value)}
          >
            <option value="">—</option>
            {#each preview.header as column}<option value={column}>{column}</option>{/each}
          </select>
        </label>
      {/if}
      {#if preview.mode === 'activities' || !preview.mode}
        <div class="roles">
          {#each ACTIVITY_ROLES as { label, role }}
            <label class="role">
              <span>{label}</span>
              <select
                class="st-select"
                aria-label="{label} column"
                value={preview.roles[role] ?? ''}
                on:change={e => setRole(role, e.currentTarget.value)}
              >
                <option value="">—</option>
                {#each preview.header as column}<option value={column}>{column}</option>{/each}
              </select>
            </label>
          {/each}
        </div>
        {#if preview.mode === 'activities'}
          {@const parameters = preview.header.filter(c => !Object.values(preview?.roles ?? {}).includes(c))}
          <div class="text-muted-foreground">
            {parameters.length
              ? `Parameters: ${parameters.join(', ')}`
              : 'No other columns: activities have no parameters.'}
          </div>
        {/if}
      {/if}
      {#if preview.mode === 'resources' && preview.resources.length}
        <div class="flex items-center gap-2">
          <span>Numeric values between samples</span>
          <select
            class="st-select"
            aria-label="Numeric interpolation"
            value={csvConfig.interpolation ?? 'constant'}
            on:change={e =>
              (csvConfig = { ...csvConfig, interpolation: e.currentTarget.value === 'linear' ? 'linear' : undefined })}
          >
            <option value="constant">Hold the last value</option>
            <option value="linear">Interpolate linearly</option>
          </select>
        </div>
        <table class="resources">
          <thead
            ><tr
              ><th>Resource{preview.longForm ? ' (one per name)' : ''}</th><th>Type</th><th>Units</th><th
                >Between samples</th
              ></tr
            ></thead
          >
          <tbody>
            {#each preview.resources as resource (resource.key)}
              {@const chosen = csvConfig.resources?.[resource.key] ?? {}}
              {@const type = chosen.type ?? resource.type}
              <tr>
                <td>{resource.name}</td>
                <td>
                  <select
                    class="st-select"
                    aria-label="{resource.key} type"
                    value={type}
                    on:change={e =>
                      setResource(
                        resource.key,
                        'type',
                        e.currentTarget.value === resource.type ? '' : e.currentTarget.value,
                      )}
                  >
                    {#each ['real', 'integer', 'boolean', 'string'] as option}<option value={option}>{option}</option
                      >{/each}
                  </select>
                </td>
                <td>
                  <input
                    class="st-input w-20"
                    aria-label="{resource.key} units"
                    value={chosen.units ?? resource.units}
                    on:change={e =>
                      setResource(
                        resource.key,
                        'units',
                        e.currentTarget.value === resource.units ? '' : e.currentTarget.value,
                      )}
                  />
                </td>
                <td>
                  {#if numeric(type)}
                    <select
                      class="st-select"
                      aria-label="{resource.key} interpolation"
                      value={chosen.interpolation ?? ''}
                      on:change={e => setResource(resource.key, 'interpolation', e.currentTarget.value)}
                    >
                      <option value="">As above</option>
                      <option value="constant">Hold</option>
                      <option value="linear">Linear</option>
                    </select>
                  {:else}
                    <span class="text-muted-foreground">Hold</span>
                  {/if}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
        <div class="text-muted-foreground">
          Types are inferred from the rows shown; the import checks every row. A blank cell is no sample (the value
          holds); write <code>gap</code> where data is missing, or
          <code>null</code> for no value.
        </div>
      {/if}
      {#if preview.problem}<div class="text-red-700" role="alert">{preview.problem}</div>{/if}
    </fieldset>
  {/if}
  {#if adaptersLoaded && !adapters.length}
    <div class="text-red-700" role="status">No ingest worker is running: an import waits until one starts.</div>
  {/if}
  {#if offerAdd}
    <label class="flex items-center gap-2">
      <input type="checkbox" bind:checked={addWhenImported} />
      Add it to this analysis
    </label>
  {/if}
  <div class="text-muted-foreground">
    Spreadsheets and simple JSON import directly: a CSV with a <code>start</code> column is activities, one with a
    <code>time</code> column resources. Synthetic examples:
    {#each EXAMPLES as example, i}<a href="{base}/examples/sources/{example.file}" download>{example.label}</a>{i <
      EXAMPLES.length - 1
        ? ', '
        : '.'}
    {/each}
  </div>
  <div class="text-muted-foreground">
    Uploads go through the browser. For very large products, import from the server with the source-ingest CLI.
  </div>
  <div class="flex items-center gap-2">
    <Button type="submit" size="sm" disabled={!file || importing || !!preview?.problem}
      >{importing ? 'Uploading…' : 'Import'}</Button
    >
    {#if imported}<span role="status">{imported}</span>{/if}
  </div>
</form>

<style>
  .field {
    display: grid;
    gap: 4px;
  }

  .preview {
    border: 1px solid var(--st-gray-20);
    border-radius: 4px;
    display: grid;
    gap: 8px;
    padding: 8px;
  }

  .roles {
    display: grid;
    gap: 4px 8px;
    grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
  }

  .role {
    align-items: center;
    display: grid;
    gap: 6px;
    grid-template-columns: 64px 1fr;
  }

  .resources {
    border-collapse: collapse;
  }

  .resources th,
  .resources td {
    padding: 2px 8px 2px 0;
    text-align: left;
  }
</style>

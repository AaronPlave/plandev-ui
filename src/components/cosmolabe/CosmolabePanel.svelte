<svelte:options immutable={true} />

<script lang="ts">
  import { env } from '$env/dynamic/public';
  import type {
    CosmolabeViewer,
    HostActionEvent,
    HostContextAction,
    HostLayerSpec,
    HostNotice,
    HostToolSection,
    HostToolSpec,
    MissionActivitySpec,
  } from '@cosmolabe/viewer';
  import { onDestroy } from 'svelte';
  import { activityDirectivesMap, selectActivity, selectedActivityDirectiveId } from '../../stores/activities';
  import {
    plan,
    planEndTimeMs,
    planReadOnly,
    planRevision,
    planStartTimeMs,
    timeCursorMs,
    viewTimeRange,
  } from '../../stores/plan';
  import {
    latestSchedulingRequest,
    schedulingGoalSpecifications,
    schedulingPlanSpecification,
  } from '../../stores/scheduling';
  import {
    selectedSpanId,
    simulationDataset,
    simulationDatasetId,
    spanUtilityMaps,
    spans,
    spansMap,
  } from '../../stores/simulation';
  import type { User } from '../../types/app';
  import type { SchedulingGoalPlanSpecification } from '../../types/scheduling';
  import type { SimulationDataset, Span } from '../../types/simulation';
  import type { ViewGridSection } from '../../types/view';
  import {
    activityId,
    destinationOf,
    destinationProblems,
    findPasses,
    fitToPlan,
    formatLatLon,
    goalInvocation,
    planetocentric,
    polygonOutlines,
    regionOf,
    regionRing,
    resolveMission,
    selectionAction,
    sensorIntervals,
    simulatedStateSource,
    spanIdOf,
    spansToActivities,
    stateSamples,
    targetOutcome,
    windowProblems,
    withDestination,
    withRegion,
    type CosmolabeAdapter,
    type CosmolabeMission,
    type CosmolabeObservation,
    type CosmolabeProposal,
    type Interval,
    type PassSearch,
  } from '../../utilities/cosmolabe';
  import effects from '../../utilities/effects';
  import { featurePermissions } from '../../utilities/permissions';
  import { goalParameterSchema } from '../../utilities/scheduling';
  import { getIntervalInMs } from '../../utilities/time';
  import GridMenu from '../menus/GridMenu.svelte';
  import Panel from '../ui/Panel.svelte';

  export let gridSection: ViewGridSection;
  export let user: User | null = null;

  type CosmolabeModule = typeof import('@cosmolabe/viewer');
  type ScriptProbePoint = NonNullable<ReturnType<CosmolabeViewer['control']['getProbePoint']>>;
  type Location = { body: string; frame: string; latDeg: number; lonDeg: number };
  /** Where the proposed window comes from: the cursor, a found pass, or an Event Finder result. */
  type WindowBase =
    | { kind: 'cursor' }
    | { kind: 'pass'; ms: number }
    | { detail: string; endMs: number; kind: 'event' | 'staged'; startMs: number };
  const OWNER = 'plandev';

  let container: HTMLDivElement;
  let lib: CosmolabeModule | null = null;
  let viewer: CosmolabeViewer | null = null;
  let mission: CosmolabeMission | null = null;
  let adapter: CosmolabeAdapter | null = null;
  /** Until the viewer is mounted PlanDev says what is happening; after that the workspace shows its own loading. */
  let status: 'idle' | 'loading' | 'ready' | 'unavailable' | 'error' = 'idle';
  let message = '';
  let offs: (() => void)[] = [];
  let loadedModel: string | undefined = undefined;
  let loading: Promise<void> = Promise.resolve();

  /** The last cursor time the viewer itself set, so its echo through PlanDev's store is not sent back. */
  let cursorFromViewerMs: number | null = null;
  /** The last view window the viewer itself set (its timeline zoom/pan), likewise not sent back. */
  let windowFromViewer = '';
  /** The host activities last given to the viewer. */
  let pushedActivities: MissionActivitySpec[] = [];
  /** The viewer's selected activity, as its last `activitySelect` said. */
  let viewerActivity: string | null = null;
  /** The selected activity's mission-evaluated observations, as given to the scene. */
  let shownObservations: CosmolabeObservation[] = [];
  /** Each vehicle's simulated position at the end of the shown simulation (where it landed). */
  let finalPositions: Record<string, { latDeg: number; lonDeg: number }> = {};
  let finalFor: number | null = null;

  /** The goal invocation spatial inputs go to, when the operator chose among several. */
  let goalChoice: number | null = null;
  /** The outcome of the last spatial input, said once it is known (never before it is persisted). */
  let result: HostNotice | null = null;
  let writing = false;
  /** Optional mission planning layers the operator turned on, and their data once fetched. */
  let layerShown: Record<string, boolean> = {};
  let layerData: Record<string, unknown> = {};

  // Exploratory pass planning (missions with `targets`, e.g. MRO).
  let probe: ScriptProbePoint | null = null;
  /** A point chosen with the context menu's action; a newer probe pin replaces it. */
  let chosenPoint: Location | null = null;
  /** A staged target loaded back into the form; proposing then replaces it under the same id. */
  let editing: (typeof staged)[number] | null = null;
  let base: WindowBase = { kind: 'cursor' };
  let lastEvent = '';
  /** An explicit "fit to plan" of the window; any new window choice drops it. */
  let fitted: (Interval & { from: string }) | null = null;
  let halfWindowMin = 15;
  let staging = false;
  let searchFrom = '';
  let searchTo = '';
  let rangeForPlan: number | null = null;
  let searching = false;
  let searchError = '';
  let search: (PassSearch & { at: string; range: Interval; unavailable: string }) | null = null;
  let vehicleState = '';

  $: modelName = $plan?.model?.name;
  $: if (container && modelName !== loadedModel) {
    loadedModel = modelName;
    loading = loading.then(() => open(modelName));
  }
  $: if ($plan && $plan.id !== rangeForPlan) {
    rangeForPlan = $plan.id;
    goalChoice = null;
    result = null;
    searchFrom = isoInput($planStartTimeMs);
    searchTo = isoInput($planEndTimeMs);
  }

  // ── PlanDev → Cosmolabe ────────────────────────────────────────────────────────────────
  $: ready = status === 'ready' && viewer !== null;
  // Cosmolabe's own timeline is shown (and collapsed or expanded) natively; its window and PlanDev's follow each
  // other, the cursor is shared both ways, and Cosmolabe's transport is the only clock.
  $: if (ready) {
    pushTimeWindow($viewTimeRange);
  }
  $: if (ready) {
    pushTime($timeCursorMs ?? $planStartTimeMs);
  }
  $: if (ready) {
    pushActivities($spans, $simulationDatasetId);
  }
  $: selectedSpan =
    $selectedSpanId ??
    ($selectedActivityDirectiveId !== null
      ? ($spanUtilityMaps.directiveIdToSpanIdMap[$selectedActivityDirectiveId] ?? null)
      : null);
  /** PlanDev's selection as the viewer names it: plan + simulation dataset + span. */
  $: wantedActivity =
    $plan && selectedSpan !== null && $simulationDatasetId >= 0
      ? activityId($plan.id, $simulationDatasetId, selectedSpan)
      : null;
  $: if (ready) {
    pushSelection(wantedActivity);
  }
  $: if (ready && adapter?.observations) {
    pushObservations(selectedSpan !== null ? ($spansMap?.[selectedSpan] ?? null) : null, $simulationDatasetId);
  }
  // Vehicles whose state is the simulation's: follow the selected simulation dataset.
  // The selected dataset's record arrives after its id: until it does, nothing from the previous one is shown.
  $: if (ready && adapter?.missionState) {
    pushMissionState($simulationDataset?.id === $simulationDatasetId ? $simulationDataset : null, $simulationDatasetId);
  }
  /** The selected simulation was run on an earlier revision of the plan: what the scene shows is out of date. */
  $: stateStale =
    adapter?.missionState && $simulationDataset && $simulationDataset.plan_revision !== $planRevision
      ? `The 3D view shows simulation ${$simulationDataset.id} of plan revision ${$simulationDataset.plan_revision}; the plan has changed since. Simulate to see the current flights.`
      : '';
  /** Only what needs the operator's attention reaches the scene; loading is the workspace's own. */
  $: attention = stateProblem
    ? ({ text: stateProblem, tone: 'error' } satisfies HostNotice)
    : stateStale
      ? ({ text: stateStale, tone: 'warning' } satisfies HostNotice)
      : null;
  $: if (ready) {
    viewer?.extensions.setNotice(attention);
  }

  // ── Spatial goal inputs ──────────────────────────────────────────────────────────────────
  $: canEdit = !!$plan && featurePermissions.schedulingGoalsPlanSpec.canUpdate(user, $plan) && !$planReadOnly;
  $: spatialGoalName = adapter?.destination?.goal ?? adapter?.region?.goal ?? null;
  $: invocation = spatialGoalName
    ? goalInvocation($schedulingGoalSpecifications, spatialGoalName, goalChoice, {
        argument: adapter?.goalVehicleArgument,
        name: null,
      })
    : { candidates: [], goal: null };
  $: goal = invocation.goal;
  $: goalVehicle =
    goal && adapter?.goalVehicleArgument
      ? String((goal.arguments as Record<string, unknown>)?.[adapter.goalVehicleArgument] ?? adapter.vehicle)
      : (adapter?.vehicle ?? '');
  $: destination = adapter?.destination && goal ? destinationOf(adapter.destination, goal.arguments) : null;
  $: region = adapter?.region && goal ? regionOf(adapter.region, goal.arguments) : null;
  /** Why spatial inputs cannot be applied now; null when they can. */
  $: blocked = !spatialGoalName
    ? null
    : !invocation.candidates.length
      ? `This plan has no ${spatialGoalName} goal. Add it in Scheduling.`
      : !goal
        ? `This plan has ${invocation.candidates.length} ${spatialGoalName} goals: choose one in Mission planning.`
        : !canEdit
          ? 'You do not have permission to change this plan’s scheduling goals.'
          : writing
            ? 'Saving the previous change…'
            : null;
  $: if (ready) {
    pushLayers(destination, region, finalPositions, goalVehicle, layerShown, layerData);
  }

  // ── Exploratory proposals (missions with `targets`) ─────────────────────────────────────
  $: goalSpec = adapter?.targets
    ? ($schedulingGoalSpecifications.find(spec => spec.goal_metadata?.name === adapter?.targets?.goal) ?? null)
    : null;
  $: staged = adapter && goalSpec ? safeRead(adapter, goalSpec.arguments) : [];
  $: planBounds = { endMs: $planEndTimeMs, startMs: $planStartTimeMs };
  $: probed = probe
    ? {
        ...planetocentric(probe.point.bodyFixedPositionKm),
        body: probe.point.bodyName,
        frame: probe.point.frame ?? `IAU_${probe.point.bodyName.toUpperCase()}`,
      }
    : null;
  $: location = editing
    ? {
        body: adapter?.targets?.body ?? '',
        frame: `IAU_${(adapter?.targets?.body ?? '').toUpperCase()}`,
        latDeg: editing.latDeg,
        lonDeg: editing.lonDeg,
      }
    : (chosenPoint ?? probed);
  $: locationKey = location ? `${location.body}/${location.latDeg}/${location.lonDeg}` : '';
  // Pass results belong to the location they were searched for.
  $: if (search && search.at !== locationKey) {
    search = null;
  }
  $: cursorMs = $timeCursorMs ?? $planStartTimeMs;
  $: raw = rawWindow(base, cursorMs, halfWindowMin);
  // A fit applies only to the window it was made from: any change to that window (cursor, pass, ±) drops it.
  $: rawKey = `${raw.startMs}/${raw.endMs}`;
  $: proposedWindow = fitted?.from === rawKey ? { ...fitted, detail: `${raw.detail}, fitted to the plan` } : raw;
  $: windowIssues = windowProblems(proposedWindow, planBounds);
  $: canFit = windowIssues.length > 0 && fitToPlan(proposedWindow, planBounds) !== null;
  $: proposal =
    location && $plan && adapter
      ? ({
          body: location.body,
          frame: location.frame,
          id: editing?.id ?? `cosmo-${Date.now().toString(36)}`,
          latDeg: location.latDeg,
          lonDeg: location.lonDeg,
          name: editing?.name ?? `${location.body} ${location.latDeg.toFixed(2)}°, ${location.lonDeg.toFixed(2)}°`,
          source: {
            app: 'cosmolabe',
            location: editing ? 'staged-target' : 'probe',
            planId: $plan.id,
            simulationDatasetId: $simulationDatasetId >= 0 ? $simulationDatasetId : null,
            window: base.kind === 'event' ? 'event-result' : base.kind === 'pass' ? 'pass-search' : 'viewer-time',
            windowDetail: proposedWindow.detail,
          },
          window: {
            // Empty when the window is invalid; `problems` then blocks staging.
            end: Number.isFinite(proposedWindow.endMs) ? new Date(proposedWindow.endMs).toISOString() : '',
            start: Number.isFinite(proposedWindow.startMs) ? new Date(proposedWindow.startMs).toISOString() : '',
          },
        } satisfies CosmolabeProposal)
      : null;
  $: halfValid = typeof halfWindowMin === 'number' && halfWindowMin > 0;
  $: problems = [
    // The window is checked here (against the plan) unless it is already invalid; the adapter checks the rest.
    ...(proposal && adapter
      ? (adapter.targets?.check({ ...proposal, window: windowIssues.length ? null : proposal.window }) ?? [])
      : []),
    ...(halfValid || (base.kind !== 'cursor' && base.kind !== 'pass' && raw === base)
      ? windowIssues
      : ['Enter the window’s ± minutes (more than 0).']),
    ...(adapter?.targets && !goalSpec ? [`This plan has no ${adapter.targets.goal} goal. Add it in Scheduling.`] : []),
  ];
  $: request = $latestSchedulingRequest;
  $: specRevision = $schedulingPlanSpecification?.revision;

  // ── The native Mission planning tool and contextual actions ─────────────────────────────
  $: tool = adapter
    ? planningTool({
        blocked,
        destination,
        goal,
        invocation,
        layerShown,
        outcome: result,
        region,
        revision: specRevision,
        run: request,
        targetState: {
          base,
          canFit,
          directives: $activityDirectivesMap,
          editing,
          halfWindowMin,
          location,
          problems,
          proposedWindow,
          request,
          search,
          searchError,
          searching,
          specRevision,
          staged,
          staging,
          vehicleState,
        },
      })
    : null;
  $: if (ready) {
    viewer?.extensions.setTool(tool);
  }
  $: if (ready) {
    viewer?.extensions.setContextActions(contextActions(blocked));
  }

  async function open(model: string | undefined) {
    await close();
    const indexUrl = env.PUBLIC_COSMOLABE_MISSIONS_URL;
    if (!indexUrl) {
      return fail('unavailable', 'PUBLIC_COSMOLABE_MISSIONS_URL is not set: no 3D mission scenes are configured.');
    }
    status = 'loading';
    message = 'Starting the 3D view…';
    try {
      const found = resolveMission(await (await fetch(indexUrl)).json(), indexUrl, model);
      if (!found) {
        return fail('unavailable', `No 3D mission scene for model “${model ?? '—'}”.`);
      }
      mission = found;
      adapter = (await import(/* @vite-ignore */ found.adapterUrl)) as CosmolabeAdapter;
      lib ??= await import('@cosmolabe/viewer');
      // PlanDev's plans and activity tables stay in PlanDev; the workspace keeps its own timeline and tools.
      viewer = await lib.mountCosmolabe(container, { ui: { catalogBrowser: false, homeScreen: false } });
      viewer.control.setPlaying(false);
      listen(viewer, lib);
      await viewer.loadCatalog(found.catalogUrl);
      // The scene follows PlanDev's clock; it does not start playing on its own.
      viewer.control.setPlaying(false);
      if (import.meta.env.DEV) {
        // ponytail: dev-only handle for browser tests; no production code reads it.
        (window as unknown as { plandevCosmolabe: CosmolabeViewer }).plandevCosmolabe = viewer;
      }
      status = 'ready';
      message = '';
    } catch (e) {
      const text = (e as Error).message ?? String(e);
      await close();
      fail('error', /already mounted/.test(text) ? 'The 3D view is already open in another panel.' : text);
    }
  }

  function fail(s: typeof status, m: string) {
    status = s;
    message = m;
  }

  async function close() {
    offs.forEach(off => off());
    offs = [];
    const v = viewer;
    viewer = null;
    status = 'idle';
    probe = null;
    chosenPoint = null;
    editing = null;
    base = { kind: 'cursor' };
    fitted = null;
    lastEvent = '';
    search = null;
    viewerActivity = null;
    pushedActivities = [];
    stateFor = '';
    stateRequest++;
    shownObservations = [];
    finalPositions = {};
    finalFor = null;
    windowFromViewer = '';
    await v?.dispose();
  }

  function listen(v: CosmolabeViewer, cl: CosmolabeModule) {
    const c = v.control;
    offs.push(
      c.on('time', ({ cause, et }) => {
        // Loading a scene is not the operator moving time; PlanDev keeps its cursor.
        if (cause === 'host' || status !== 'ready') {
          return;
        }
        readVehicle();
        const ms = Math.round(cl.etToDate(et).getTime());
        cursorFromViewerMs = ms;
        timeCursorMs.set(ms);
        reveal(ms);
      }),
      v.onTimeWindow(({ end, start }) => {
        if (status !== 'ready') {
          return;
        }
        const w = { end: Date.parse(end), start: Date.parse(start) };
        windowFromViewer = `${w.start}/${w.end}`;
        viewTimeRange.set(w);
      }),
      c.on('activitySelect', ({ id }) => {
        const was = viewerActivity;
        viewerActivity = id;
        if (id === null) {
          // The viewer let go of PlanDev's selected activity (the operator cleared it, or its record went).
          if (was !== null && was === wantedActivity) {
            selectActivity(null, null, false);
          }
          return;
        }
        const spanId = $plan ? spanIdOf(id, $plan.id, $simulationDatasetId) : null;
        // Only PlanDev's own activities select in PlanDev; anything else in the scene stays a scene selection.
        if (spanId !== null && spanId !== selectedSpan && $spansMap?.[spanId]) {
          selectActivity(null, spanId, false);
        }
      }),
      v.observations.onSelect(pick => {
        // A footprint that is one exposure's span selects that span in PlanDev (its parent stays its context);
        // PlanDev's Selected Activity shows what the mission computed for it.
        const o = shownObservations.find(x => x.spec.name === pick.name);
        const spanId = pick.footprint !== null ? o?.footprintSpans?.[pick.footprint] : null;
        if (spanId != null && spanId !== selectedSpan && $spansMap?.[spanId]) {
          selectActivity(null, spanId, false);
        }
      }),
      v.extensions.onAction(onAction),
      c.on('probe', () => {
        probe = c.getProbePoint?.() ?? null;
        if (probe) {
          editing = null; // a new pin starts a new proposal
          chosenPoint = null;
        }
      }),
      c.on('events', () => {
        const event = selectedEventWindow(v, cl);
        const key = event ? `${event.detail}/${event.startMs}/${event.endMs}` : '';
        // A newly selected Event Finder result becomes the window; one that stays selected does not override a
        // later choice (a pass, the cursor).
        if (key !== lastEvent) {
          lastEvent = key;
          if (event) {
            chooseWindow({ ...event, kind: 'event' });
          } else if (base.kind === 'event') {
            chooseWindow({ kind: 'cursor' });
          }
        }
      }),
    );
  }

  // ── Mission planning: the tool's content ────────────────────────────────────────────────

  function planningTool(s: {
    blocked: string | null;
    destination: typeof destination;
    goal: SchedulingGoalPlanSpecification | null;
    invocation: typeof invocation;
    layerShown: Record<string, boolean>;
    outcome: HostNotice | null;
    region: typeof region;
    revision: number | undefined;
    run: typeof request;
    targetState: Record<string, unknown>;
  }): HostToolSpec | null {
    const a = adapter;
    if (!a) {
      return null;
    }
    const sections: HostToolSection[] = [];
    if (a.destination || a.region) {
      const goalName = a.destination?.goal ?? a.region?.goal ?? '';
      if (s.invocation.candidates.length > 1) {
        sections.push({
          items: s.invocation.candidates.map(g => ({
            actions:
              g.goal_invocation_id === s.goal?.goal_invocation_id
                ? []
                : [{ id: `goal:${g.goal_invocation_id}`, label: 'Use' }],
            detail: g.goal_invocation_id === s.goal?.goal_invocation_id ? 'Spatial inputs go here' : undefined,
            id: String(g.goal_invocation_id),
            label: `${goalName} #${g.goal_invocation_id}${
              a.goalVehicleArgument
                ? ` · ${(g.arguments as Record<string, unknown>)?.[a.goalVehicleArgument] ?? '—'}`
                : ''
            } · priority ${g.priority}`,
            tone: g.goal_invocation_id === s.goal?.goal_invocation_id ? 'success' : undefined,
          })),
          title: `${goalName} goal`,
        });
      }
      const why = s.blocked ? [{ text: s.blocked, tone: 'warning' as const }] : [];
      if (a.destination) {
        const d = a.destination;
        sections.push({
          actions: s.destination ? [{ id: 'show-destination', label: 'Show' }] : [],
          notes: s.destination
            ? []
            : [
                {
                  text: `Right-click the terrain, or pin a point with the probe: Set as ${d.label.toLowerCase()}.`,
                  tone: 'info',
                },
              ],
          rows: [[s.goal ? `${goalVehicle}` : d.label, s.destination ? formatLatLon(s.destination) : 'not set']],
          title: d.label,
        });
      }
      if (a.region) {
        const r = a.region;
        sections.push({
          actions: [
            {
              body: r.body,
              draw: 'polygon',
              hint: 'Draw a polygon on the terrain; then choose “Use as …” on it.',
              id: 'draw-region',
              label: 'Draw region',
            },
            ...(s.region ? [{ disabled: s.blocked ?? false, id: 'clear-region', label: 'Clear' }] : []),
          ],
          notes: s.region
            ? []
            : [
                {
                  text: `Draw or select a polygon, then choose “Use as ${r.label.toLowerCase()}” on it.`,
                  tone: 'info',
                },
              ],
          rows: s.region
            ? [
                ['Name', s.region.name || '—'],
                ['Corners', String(s.region.ring.length - 1)],
              ]
            : [['Region', 'not set']],
          title: r.label,
        });
      }
      // The latest Schedule run of the current inputs, when it failed: the goal's own reason (e.g. landing slope,
      // terrain coverage), not a generic error.
      const run = s.run;
      const failed =
        run && run.specification_revision === s.revision && run.status === 'failed'
          ? String((run.reason as { message?: string } | null)?.message ?? 'no reason given')
          : null;
      sections.push({
        notes: [
          ...why,
          ...(s.outcome ? [s.outcome] : []),
          ...(failed
            ? [{ text: `Schedule run #${run?.analysis_id} failed: ${failed.slice(0, 400)}`, tone: 'error' as const }]
            : []),
          { text: 'Nothing is scheduled until you run Schedule.', tone: 'info' },
        ],
      });
    }
    if (a.layers?.length) {
      sections.push({
        notes: a.layers
          .filter(l => s.layerShown[l.id] && l.description)
          .map(l => ({ text: l.description!, tone: 'info' })),
        title: 'Planning layers',
        toggles: a.layers.map(l => ({
          checked: !!s.layerShown[l.id],
          hint: l.description,
          id: `layer:${l.id}`,
          label: l.label,
        })),
      });
    }
    if (a.targets) {
      sections.push(...targetSections());
    }
    return sections.length ? { icon: a.targets ? 'satellite' : 'target', label: 'Mission planning', sections } : null;
  }

  function contextActions(why: string | null): HostContextAction[] {
    const a = adapter;
    const out: HostContextAction[] = [];
    if (a?.destination) {
      out.push({
        body: a.destination.body,
        disabled: why ?? false,
        hint: `Writes ${a.destination.goal}’s ${a.destination.arguments.latitude}/${a.destination.arguments.longitude}; nothing is scheduled.`,
        id: 'set-destination',
        label: `Set as ${a.destination.label.toLowerCase()}`,
        on: 'surface-point',
      });
    }
    if (a?.region) {
      out.push({
        body: a.region.body,
        disabled: why ?? false,
        geometry: ['Polygon'],
        hint: `Writes ${a.region.goal}’s ${a.region.arguments.region}; nothing is scheduled.`,
        id: 'use-region',
        label: `Use as ${a.region.label.toLowerCase()}`,
        on: 'feature',
      });
    }
    if (a?.targets) {
      out.push({ body: a.targets.body, id: 'target-point', label: 'Plan an observation here', on: 'surface-point' });
    }
    return out;
  }

  async function onAction(e: HostActionEvent) {
    const a = adapter;
    if (!a) {
      return;
    }
    const [kind, arg] = e.action.split(/:(.*)/s);
    if (kind === 'goal') {
      goalChoice = Number(arg);
    } else if (kind === 'layer') {
      layerShown = { ...layerShown, [arg]: e.value === true };
      if (e.value === true) {
        void fetchLayer(arg);
      }
    } else if (e.action === 'set-destination' && e.target.kind === 'surface-point' && a.destination) {
      const d = a.destination;
      const point = { ...e.target, frame: e.target.frame ?? 'unknown frame' };
      const why = destinationProblems(d, point);
      if (why.length) {
        result = { text: why.join(' '), tone: 'error' };
        return;
      }
      await writeGoal(
        args => withDestination(d, args, point),
        `${d.label} set to ${formatLatLon(point)}`,
        `${d.label} not set`,
      );
    } else if (e.action === 'use-region' && e.target.kind === 'feature' && a.region) {
      const r = a.region;
      const { problems: why, ring } = regionRing(r, e.target);
      if (!ring) {
        result = { text: why.join(' '), tone: 'error' };
        return;
      }
      const name = e.target.name;
      await writeGoal(
        args => withRegion(r, args, ring, name),
        `${r.label} set to “${name}” (${ring.length - 1} corners)`,
        `${r.label} not set`,
      );
    } else if (e.action === 'clear-region' && a.region) {
      const r = a.region;
      await writeGoal(args => withRegion(r, args, null, ''), `${r.label} cleared`, `${r.label} not cleared`);
    } else if (e.action === 'show-destination' && destination && a.destination) {
      viewer?.control.gotoCoordinates(a.destination.body, destination.latDeg, destination.lonDeg, {
        animate: true,
        latitude: 'planetocentric',
        longitude: 'east',
      });
    } else if (a.targets) {
      onTargetAction(e, kind, arg);
    }
  }

  /**
   * Writes the chosen goal invocation's arguments, edited from the latest copy PlanDev holds (other arguments, and
   * edits made meanwhile in Scheduling, are kept), with the schema of its own revision. Says it worked only once the
   * write is persisted, and nothing at all when the plan changed in the meantime.
   */
  async function writeGoal(edit: (args: unknown) => Record<string, unknown>, done: string, failed: string) {
    const p = $plan;
    const target = goal;
    if (!p || !target || blocked) {
      result = { text: `${failed}: ${blocked ?? 'no goal'}`, tone: 'error' };
      return;
    }
    const latest = $schedulingGoalSpecifications.find(s => s.goal_invocation_id === target.goal_invocation_id);
    if (!latest) {
      result = { text: `${failed}: the goal was removed.`, tone: 'error' };
      return;
    }
    const { goal_metadata, ...spec } = latest;
    const schema = goalParameterSchema(goal_metadata?.versions, latest.goal_revision);
    writing = true;
    result = null;
    try {
      const ok = await effects.updateSchedulingGoalPlanSpecification(
        p,
        { ...spec, arguments: edit(latest.arguments) },
        schema as never,
        [],
        user,
      );
      if ($plan?.id !== p.id) {
        return;
      }
      result = ok
        ? { text: `${done} in ${goal_metadata?.name ?? 'the goal'} #${latest.goal_invocation_id}.`, tone: 'success' }
        : { text: `${failed}: PlanDev did not save it (see the error message). The goal is unchanged.`, tone: 'error' };
    } finally {
      writing = false;
    }
  }

  async function fetchLayer(id: string) {
    const l = adapter?.layers?.find(x => x.id === id);
    if (!l || layerData[id] || !mission) {
      return;
    }
    try {
      const res = await fetch(new URL(l.url, mission.adapterUrl));
      if (!res.ok) {
        throw new Error(`${res.status}`);
      }
      layerData = { ...layerData, [id]: await res.json() };
    } catch (e) {
      result = { text: `${l.label} could not be loaded (${(e as Error).message}).`, tone: 'error' };
      layerShown = { ...layerShown, [id]: false };
    }
  }

  /**
   * PlanDev's spatial inputs as read-only scene layers: the goal's destination (a labelled crosshair), its region
   * (a labelled outline), where the simulation actually landed the vehicle (a labelled diamond), and the mission's
   * optional planning layers.
   */
  function pushLayers(
    dest: typeof destination,
    reg: typeof region,
    finals: typeof finalPositions,
    vehicleName: string,
    shown: Record<string, boolean>,
    data: Record<string, unknown>,
  ) {
    const v = viewer;
    const a = adapter;
    if (!v || !a) {
      return;
    }
    const layers: HostLayerSpec[] = [];
    for (const l of a.layers ?? []) {
      if (shown[l.id] && data[l.id]) {
        layers.push({
          body: l.body,
          color: l.color,
          coordinates: l.coordinates as never,
          geojson: (l.outline ? polygonOutlines(data[l.id] as never) : data[l.id]) as never,
          id: `layer-${l.id}`,
          name: l.label,
          style: l.style,
        });
      }
    }
    const landed = finals[vehicleName];
    // Where the simulation left the vehicle, when that is not where it was asked to land (a refused or other hop).
    const apart = (p: { latDeg: number; lonDeg: number }, q: { latDeg: number; lonDeg: number }) =>
      Math.hypot(
        (p.latDeg - q.latDeg) * 30323,
        (((p.lonDeg - q.lonDeg + 540) % 360) - 180) * 30323 * Math.cos((p.latDeg * Math.PI) / 180),
      ) > 25;
    if (landed && a.destination && (!dest || apart(landed, dest))) {
      layers.push({
        body: a.destination.body,
        color: '#7fd1ff',
        coordinates: a.destination.coordinates as never,
        geojson: {
          features: [
            {
              geometry: { coordinates: [landed.lonDeg, landed.latDeg], type: 'Point' },
              properties: { name: `${vehicleName} simulated landing (simulation ${finalFor})` },
              type: 'Feature',
            },
          ],
          type: 'FeatureCollection',
        },
        id: 'landed',
        name: 'Simulated landing',
        style: {
          labels: { field: 'name', halo: true },
          point: { halo: true, shape: 'diamond', sizePx: 12 },
          version: 1,
        },
      });
    }
    if (reg && a.region) {
      layers.push({
        body: a.region.body,
        color: '#ffd11a',
        coordinates: a.region.coordinates as never,
        geojson: {
          features: [
            {
              geometry: { coordinates: [reg.ring], type: 'Polygon' },
              properties: { name: `${reg.name || a.region.label} (requested ${a.region.label.toLowerCase()})` },
              type: 'Feature',
            },
          ],
          type: 'FeatureCollection',
        },
        id: 'region',
        name: a.region.label,
        style: {
          labels: { field: 'name', halo: true },
          polygon: { fillOpacity: 0.06, outlineWidthPx: 2.5 },
          version: 1,
        },
      });
    }
    if (dest && a.destination) {
      layers.push({
        body: a.destination.body,
        color: '#ff6b5a',
        coordinates: a.destination.coordinates as never,
        geojson: {
          features: [
            {
              geometry: { coordinates: [dest.lonDeg, dest.latDeg], type: 'Point' },
              properties: { name: `${vehicleName} ${a.destination.label.toLowerCase()}` },
              type: 'Feature',
            },
          ],
          type: 'FeatureCollection',
        },
        id: 'destination',
        name: a.destination.label,
        style: {
          labels: { field: 'name', halo: true },
          point: { halo: true, shape: 'crosshair', sizePx: 26 },
          version: 1,
        },
      });
    }
    try {
      v.layers.replace(OWNER, layers);
    } catch (e) {
      console.warn('[3D Mission View] planning layers could not be drawn:', e);
    }
  }

  // ── Exploratory pass planning (MRO-style `targets`) ─────────────────────────────────────

  function targetSections(): HostToolSection[] {
    const t = adapter?.targets;
    if (!t) {
      return [];
    }
    const out: HostToolSection[] = [];
    const loc = location;
    out.push({
      actions: loc
        ? [{ id: 'look', label: 'Show' }, ...(editing ? [{ id: 'cancel-edit', label: 'Cancel edit' }] : [])]
        : [],
      notes: [
        ...(vehicleState ? [{ text: vehicleState, tone: 'warning' as const }] : []),
        ...(loc
          ? []
          : [
              {
                text: `Right-click ${t.body} (Plan an observation here), or pin a point with the probe.`,
                tone: 'info' as const,
              },
            ]),
      ],
      rows: loc ? [[editing ? `Editing ${editing.name}` : 'Location', `${loc.body} ${latLon(loc)}`]] : [],
      title: 'Location',
    });
    if (loc) {
      out.push({
        actions: [
          { disabled: searching ? 'Searching…' : false, id: 'find-passes', label: `Find ${adapter?.vehicle} passes` },
        ],
        fields: [
          { id: 'search-from', label: 'From (UTC)', type: 'datetime', value: `${searchFrom}Z` },
          { id: 'search-to', label: 'To (UTC)', type: 'datetime', value: `${searchTo}Z` },
        ],
        items: search
          ? search.passes.map(pass => ({
              actions: [
                {
                  disabled: base.kind === 'pass' && base.ms === pass.ms,
                  id: `pass:${pass.ms}`,
                  label: base.kind === 'pass' && base.ms === pass.ms ? 'Chosen' : 'Use',
                },
              ],
              id: String(pass.ms),
              label: `${fmt(pass.ms)} · ≈${pass.km.toFixed(0)} km`,
            }))
          : [],
        notes: [
          ...(searchError ? [{ text: searchError, tone: 'error' as const }] : []),
          ...(search && !search.passes.length
            ? [
                {
                  text:
                    search.missing === search.samples
                      ? `No ${adapter?.vehicle} position in the 3D scene for this range (${search.unavailable}).`
                      : `No ${adapter?.vehicle} pass found in this range.`,
                  tone: 'warning' as const,
                },
              ]
            : []),
          ...(search
            ? [
                {
                  text: `Exploratory: closest ground-track distance, sampled every ${search.stepMs / 1000} s from the scene's kernels. Not instrument coverage; PlanDev re-checks when scheduling.`,
                  tone: 'info' as const,
                },
              ]
            : []),
        ],
        title: 'Find a pass',
      });
      out.push({
        actions: [
          ...(base.kind !== 'cursor' ? [{ id: 'use-cursor', label: 'Use cursor' }] : []),
          ...(canFit ? [{ id: 'fit', label: 'Fit to plan' }] : []),
          {
            disabled: problems.length ? problems[0] : staging ? 'Saving…' : false,
            id: 'propose',
            label: editing ? 'Update in PlanDev' : 'Propose to PlanDev',
            primary: true,
          },
        ],
        fields: [{ id: 'half-window', label: 'Window ± minutes', type: 'number', value: String(halfWindowMin ?? '') }],
        notes: [
          ...problems.map(p => ({ text: p, tone: 'error' as const })),
          ...(base.kind === 'event'
            ? [{ text: 'An Event Finder result is not specific to this location.', tone: 'info' as const }]
            : []),
          { text: 'Not yet validated: PlanDev evaluates it when scheduling runs.', tone: 'info' },
        ],
        rows: [
          ['Window', `${fmt(proposedWindow.startMs)} – ${fmt(proposedWindow.endMs).slice(11)} UTC`],
          ['From', proposedWindow.detail],
        ],
        title: 'Window',
      });
    }
    if (staged.length) {
      out.push({
        actions: [{ id: 'schedule', label: 'Run scheduling' }],
        items: staged.map(target => {
          const r = outcome(
            target,
            $activityDirectivesMap,
            request,
            specRevision,
            planBounds,
            goalSpec?.goal_invocation_id,
          );
          return {
            actions: [
              { id: `edit:${target.id}`, label: 'Edit' },
              { hint: 'Remove from PlanDev’s scheduling goal', id: `remove:${target.id}`, label: 'Remove' },
            ],
            detail: [...r.invalid.map(p => `${p} PlanDev will reject it; remove it to continue.`), r.text].join(' '),
            id: target.id,
            label: `${target.name}${target.window ? ` · ${target.window.start.slice(0, 16)} – ${target.window.end.slice(11, 16)}` : ''}`,
            tone:
              r.state === 'planned'
                ? 'success'
                : r.state === 'rejected' || r.state === 'run-failed'
                  ? 'error'
                  : r.state === 'changed' || r.state === 'unknown'
                    ? 'warning'
                    : undefined,
          };
        }),
        notes: request ? [{ text: `Latest run #${request.analysis_id}: ${request.status}`, tone: 'info' }] : [],
        title: 'In PlanDev',
      });
    }
    return out;
  }

  function onTargetAction(e: HostActionEvent, kind: string, arg: string) {
    if (e.action === 'target-point' && e.target.kind === 'surface-point') {
      chosenPoint = { ...e.target, frame: e.target.frame ?? `IAU_${e.target.body.toUpperCase()}` };
      editing = null;
      viewer?.extensions.openTool();
    } else if (e.action === 'look') {
      lookAtPin();
    } else if (e.action === 'cancel-edit') {
      editing = null;
    } else if (e.action === 'find-passes') {
      void findPassesHere();
    } else if (kind === 'pass') {
      choosePass(Number(arg));
    } else if (e.action === 'use-cursor') {
      chooseWindow({ kind: 'cursor' });
    } else if (e.action === 'fit') {
      fit();
    } else if (e.action === 'propose') {
      void stage();
    } else if (e.action === 'schedule') {
      void effects.schedule(false, $plan, user);
    } else if (kind === 'edit') {
      const t = staged.find(x => x.id === arg);
      if (t) {
        edit(t);
      }
    } else if (kind === 'remove') {
      void unstage(arg);
    } else if (e.action === 'search-from' && typeof e.value === 'string') {
      searchFrom = e.value.replace(/Z$/, '');
    } else if (e.action === 'search-to' && typeof e.value === 'string') {
      searchTo = e.value.replace(/Z$/, '');
    } else if (e.action === 'half-window' && typeof e.value === 'string') {
      const n = Number(e.value);
      halfWindowMin = e.value.trim() && Number.isFinite(n) ? n : (NaN as number);
    }
  }

  /** The Event Finder result selected in the viewer, as a window: exploratory, from the viewer's own kernels. */
  function selectedEventWindow(v: CosmolabeViewer, cl: CosmolabeModule) {
    const ref = v.control.getEventVisualization?.().selected;
    if (!ref || ref.query.startsWith('activity:')) {
      return null; // a selected activity is not an event search result
    }
    let event = null;
    try {
      // Result pages are bounded; walk them for the selected id.
      for (let offset = 0; !event; offset += 100) {
        const page = v.control.listEventResults?.(ref.query, { limit: 100, offset });
        if (!page?.items.length) {
          break;
        }
        event = page.items.find(e => e.id === ref.id) ?? null;
      }
    } catch {
      return null;
    }
    if (!event) {
      return null;
    }
    const ms = (et: number) => cl.etToDate(et).getTime();
    const [s, e] = event.temporality === 'interval' ? [ms(event.start), ms(event.end)] : [ms(event.et), ms(event.et)];
    return { detail: `Event Finder result “${event.label}”`, endMs: e, startMs: s };
  }

  function rawWindow(b: WindowBase, cursor: number, half: number) {
    // An emptied input gives no window rather than a zero-length one.
    const ok = typeof half === 'number' && half > 0;
    const pad = (ok ? half : NaN) * 60_000;
    const pm = `± ${ok ? half : '?'} min`;
    if (b.kind === 'event' || b.kind === 'staged') {
      // An instant event gets the ± padding; an interval is used as found.
      return b.endMs - b.startMs < 60_000
        ? { detail: `${b.detail} ${pm}`, endMs: b.endMs + pad, startMs: b.startMs - pad }
        : b;
    }
    const at = b.kind === 'pass' ? b.ms : cursor;
    const what = b.kind === 'pass' ? `sampled pass at ${fmt(at).slice(11)}` : 'time cursor';
    return { detail: `${what} ${pm}`, endMs: at + pad, startMs: at - pad };
  }

  function fit() {
    const f = fitToPlan(proposedWindow, planBounds);
    fitted = f && { ...f, from: rawKey };
  }

  function chooseWindow(b: WindowBase) {
    base = b;
    fitted = null;
  }

  /** Whether the scene has the vehicle's position at its current time (the viewer's kernels; exploratory). */
  function readVehicle() {
    if (!adapter?.targets) {
      return;
    }
    const a = viewer?.control.getObjectState?.(adapter.vehicle)?.positionAvailability;
    vehicleState = !a
      ? ''
      : a.available
        ? ''
        : `${adapter?.vehicle} position unavailable here: ${a.message ?? a.reason}`;
  }

  function pushTime(ms: number) {
    if (!viewer || !lib || !Number.isFinite(ms) || ms === cursorFromViewerMs) {
      return;
    }
    cursorFromViewerMs = null;
    viewer.control.setTime({ et: lib.etFromCalendarString(new Date(ms).toISOString()), kind: 'et' });
    readVehicle();
  }

  function pushActivities(list: typeof $spans, datasetId: number) {
    if (!viewer || !adapter || !$plan) {
      return;
    }
    pushedActivities =
      list && datasetId >= 0
        ? spansToActivities(list, {
            body: adapter.body,
            datasetId,
            planId: $plan.id,
            planName: $plan.name,
            vehicle: adapter.vehicle,
            vehicleOf: adapter.vehicleOf,
          })
        : [];
    viewer.activities.replace(OWNER, pushedActivities);
  }

  function pushSelection(want: string | null) {
    if (!viewer) {
      return;
    }
    const action = selectionAction(want, viewer.control.getSelectedActivity?.()?.id);
    if (action?.kind === 'clear') {
      // ponytail: the host API has no "deselect activity"; Cosmolabe drops the selection of an activity whose
      // record goes away, so the record is removed and restored. Scene object selection is untouched.
      const id = viewer.control.getSelectedActivity?.()?.id;
      viewer.activities.replace(
        OWNER,
        pushedActivities.filter(a => a.id !== id),
      );
      viewer.activities.replace(OWNER, pushedActivities);
    } else if (action?.kind === 'select' && viewer.control.selectActivity?.(action.id)) {
      // PlanDev's cursor goes to the activity, and the scene with it; the camera stays where the operator left it.
      const span = selectedSpan !== null ? $spansMap?.[selectedSpan] : null;
      if (span) {
        moveTime(span.startMs);
      }
    }
  }

  function moveTime(ms: number) {
    timeCursorMs.set(ms);
    // Set from inside a reactive statement, the store change does not re-run `pushTime`'s statement.
    pushTime(ms);
    reveal(ms);
  }

  /**
   * The selected activity's mission evaluation (survey footprints and the target they were asked to cover) as
   * read-only scene observations, replacing the previous ones. Attributed to this plan and simulation dataset.
   */
  function pushObservations(span: Span | null, datasetId: number) {
    const obs = adapter?.observations;
    if (!viewer || !obs || !$plan) {
      return;
    }
    try {
      const parentOf = (x: Span) => (x.parent_id != null ? ($spansMap?.[x.parent_id] ?? null) : null);
      const childrenOf = (x: Span) =>
        ($spanUtilityMaps.spanIdToChildIdsMap[x.span_id] ?? [])
          .map(id => $spansMap?.[id])
          .filter((c): c is Span => !!c);
      const next = span && datasetId >= 0 ? obs.of(span, { childrenOf, datasetId, parentOf, planId: $plan.id }) : [];
      // Selecting another exposure of the same survey keeps the scene's observation (no rebuild), only the focus moves.
      const key = (list: CosmolabeObservation[]) =>
        list.map(o => `${o.spec.name}|${o.spec.provenance?.id ?? ''}`).join(',');
      const same = key(next) === key(shownObservations);
      shownObservations = next;
      if (!same) {
        viewer.observations.replace(
          OWNER,
          shownObservations.map(o => o.spec),
        );
      }
      const focused = shownObservations.find(o => o.focus != null);
      viewer.observations.select(
        focused ? { footprint: focused.focus ?? null, name: focused.spec.name, owner: OWNER, region: false } : null,
      );
    } catch (e) {
      // Context only: the scene keeps working without it, and says nothing it cannot show.
      shownObservations = [];
      viewer.observations.remove(OWNER);
      console.warn('[3D Mission View] mission evaluation could not be drawn:', e);
    }
  }

  /** Loaded mission-state datasets; a newer request supersedes an older one still loading. */
  let stateRequest = 0;
  let stateFor = '';
  /** Why the shown simulation's vehicle or instrument states are missing; '' when nothing is wrong. */
  let stateProblem = '';

  /** Every sensor the host manages, with no state yet: unknown (never acquiring) until its profile says otherwise. */
  function unknownSensors(v: CosmolabeViewer) {
    const s = adapter?.sensors;
    if (s) {
      v.sensors.replace(
        OWNER,
        (adapter?.missionState?.vehicles ?? []).map(id => ({ intervals: [], sensor: s.sensor(id) })),
      );
    }
  }

  async function pushMissionState(ds: SimulationDataset | null, wantedId: number) {
    const ms = adapter?.missionState;
    const v = viewer;
    if (!ms || !v || !lib || !$plan) {
      return;
    }
    const key = ds && ds.status === 'success' ? `${ds.id}` : `none:${ds?.id ?? wantedId}:${ds?.status ?? ''}`;
    if (key === stateFor) {
      return;
    }
    stateFor = key;
    const request = ++stateRequest;
    // Whatever is shown belongs to the previous selection: it goes before anything is fetched, so a vehicle is
    // never drawn from one simulation while another is selected (nor kept when this one's fetch fails).
    ms.vehicles.forEach(id => v.missionState.removeSource(id));
    unknownSensors(v);
    finalPositions = {};
    finalFor = null;
    stateProblem = '';
    if (!ds || ds.status !== 'success' || !ds.simulation_start_time || !ds.simulation_end_time) {
      // No finished simulation: no vehicle is anywhere (an unsimulated flight is not animated).
      stateProblem = ds && ds.status === 'failed' ? `Simulation ${ds.id} failed: no vehicle states to show.` : '';
      return;
    }
    const startMs = Date.parse(ds.simulation_start_time);
    const span = { datasetId: ds.dataset_id, endMs: Date.parse(ds.simulation_end_time), planId: $plan.id, startMs };
    const host = new lib.HostDataAdapter(`plandev-simulation-${ds.id}`);
    const results = await Promise.allSettled(
      ms.vehicles.map(id => effects.getProfileSince(ds.dataset_id, ms.resource(id), '-00:00:01', user)),
    );
    if (request !== stateRequest || viewer !== v) {
      return; // superseded: a newer selection (or panel) owns the scene now
    }
    const problems: string[] = [];
    const finals: typeof finalPositions = {};
    ms.vehicles.forEach((id, i) => {
      const r = results[i];
      if (r.status === 'rejected') {
        problems.push(`${id}: ${(r.reason as Error)?.message ?? r.reason}`);
        return;
      }
      const segments = (r.value?.profile_segments ?? []).map(seg => ({
        startMs: startMs + getIntervalInMs(seg.start_offset),
        value: seg.is_gap ? null : seg.dynamics,
      }));
      if (!segments.length) {
        return; // this simulation has no state for the vehicle: it stays absent
      }
      try {
        const samples = stateSamples(segments, span.endMs, ms);
        v.missionState.addSource(simulatedStateSource(id, samples, ms, span, host));
        const last = samples.position.at(-1)?.position;
        if (last?.length === 3) {
          finals[id] = planetocentric(last as [number, number, number]);
        }
      } catch (e) {
        problems.push(`${id}: ${(e as Error).message}`);
      }
    });
    finalPositions = finals;
    finalFor = ds.id;
    stateProblem = problems.length
      ? `Vehicle states from simulation ${ds.id} could not be loaded (${problems.join('; ')}).`
      : '';
    pushSensors(ds, startMs, span.endMs, request, v);
  }

  /**
   * Instrument activity from the same simulation (e.g. camera power and acquisition): the scene draws a FOV while
   * acquiring. A vehicle whose resource could not be read stays host-managed with an unknown state — never
   * returned to the catalog's always-drawn behaviour, and never taken as acquiring.
   */
  async function pushSensors(
    ds: SimulationDataset,
    startMs: number,
    endMs: number,
    request: number,
    v: CosmolabeViewer,
  ) {
    const s = adapter?.sensors;
    const vehicles = adapter?.missionState?.vehicles ?? [];
    if (!s || !vehicles.length) {
      return;
    }
    const results = await Promise.allSettled(
      vehicles.map(id => effects.getProfileSince(ds.dataset_id, s.resource(id), '-00:00:01', user)),
    );
    if (request !== stateRequest || viewer !== v) {
      return;
    }
    const failed: string[] = [];
    const specs = vehicles.map((id, i) => {
      const r = results[i];
      if (r.status === 'rejected') {
        failed.push(id);
      }
      const segments =
        r.status === 'fulfilled'
          ? (r.value?.profile_segments ?? []).map(seg => ({
              startMs: startMs + getIntervalInMs(seg.start_offset),
              value: seg.is_gap ? null : seg.dynamics,
            }))
          : [];
      return { intervals: sensorIntervals(segments, endMs, s.state), sensor: s.sensor(id) };
    });
    try {
      v.sensors.replace(OWNER, specs);
    } catch (e) {
      console.warn('[3D Mission View] sensor states could not be shown:', e);
    }
    if (failed.length) {
      stateProblem = `Instrument states from simulation ${ds.id} could not be loaded for ${failed.join(', ')}; their fields of view are not shown.`;
    }
  }

  function safeRead(a: CosmolabeAdapter, args: unknown) {
    try {
      return a.targets?.read(args) ?? [];
    } catch {
      return [];
    }
  }

  /** PlanDev's view window onto Cosmolabe's timeline (no clock change), unless it came from there. */
  function pushTimeWindow(range: { end: number; start: number }) {
    if (`${range.start}/${range.end}` === windowFromViewer) {
      return;
    }
    windowFromViewer = '';
    if (viewer && Number.isFinite(range.start) && range.end > range.start) {
      viewer.setTimeWindow({ end: new Date(range.end).toISOString(), start: new Date(range.start).toISOString() });
    }
  }

  /** Scrolls the timeline, keeping its zoom, so that `ms` is visible. */
  function reveal(ms: number) {
    const { end, start } = $viewTimeRange;
    if (ms < start || ms > end) {
      const half = (end - start) / 2;
      viewTimeRange.set({ end: ms + half, start: ms - half });
    }
  }

  /** Sampled closest passes of the vehicle's sub-point over the pinned location, from the scene's own geometry. */
  async function findPassesHere() {
    const c = viewer?.control;
    if (!c || !lib || !adapter || !location || !proposal) {
      return;
    }
    const range = { endMs: Date.parse(`${searchTo}Z`), startMs: Date.parse(`${searchFrom}Z`) };
    if (!(range.endMs > range.startMs)) {
      searchError = 'The search range is empty or not a valid time range.';
      return;
    }
    const [cl, a, at, frame] = [lib, adapter, locationKey, proposal.frame];
    let unavailable = '';
    searching = true;
    searchError = '';
    try {
      const found = await findPasses(
        ms => {
          const state = c.getObjectState?.(a.vehicle, {
            center: a.body,
            frame,
            time: { et: cl.etFromCalendarString(new Date(ms).toISOString()), kind: 'et' },
          });
          if (!state?.position) {
            const why = state?.positionAvailability;
            unavailable ||= why?.message ?? why?.reason ?? 'no position';
            return null;
          }
          return state.position;
        },
        location,
        a.targets!.meanRadiusKm,
        range,
      );
      search = { ...found, at, range, unavailable };
    } catch (e) {
      searchError = `Search failed: ${(e as Error).message ?? e}`;
    } finally {
      searching = false;
    }
  }

  function choosePass(ms: number) {
    chooseWindow({ kind: 'pass', ms });
    moveTime(ms);
  }

  function lookAtPin() {
    if (location) {
      viewer?.control.gotoCoordinates(location.body, location.latDeg, location.lonDeg, {
        animate: true,
        latitude: 'planetocentric',
        longitude: 'east',
      });
    }
  }

  async function stage() {
    if (!adapter || !goalSpec || !proposal || !$plan || !goalSpec.goal_metadata || problems.length) {
      return;
    }
    staging = true;
    try {
      const { goal_metadata, ...spec } = goalSpec;
      const ok = await effects.updateSchedulingGoalPlanSpecification(
        $plan,
        {
          ...spec,
          arguments: adapter.targets!.stage(
            editing ? adapter.targets!.remove(goalSpec.arguments, editing.id) : goalSpec.arguments,
            proposal,
          ),
        },
        goalParameterSchema(goal_metadata.versions, goalSpec.goal_revision) as never,
        [],
        user,
      );
      if (ok) {
        probe = null;
        chosenPoint = null;
        editing = null;
        search = null;
        chooseWindow({ kind: 'cursor' });
        viewer?.control.clearProbePoint?.();
      }
    } finally {
      staging = false;
    }
  }

  function edit(target: (typeof staged)[number]) {
    editing = target;
    search = null;
    chooseWindow(
      target.window
        ? {
            detail: 'its staged window',
            endMs: Date.parse(target.window.end),
            kind: 'staged',
            startMs: Date.parse(target.window.start),
          }
        : { kind: 'cursor' },
    );
  }

  async function unstage(id: string) {
    if (editing?.id === id) {
      editing = null;
    }
    if (adapter && goalSpec && $plan && goalSpec.goal_metadata) {
      const { goal_metadata, ...spec } = goalSpec;
      await effects.updateSchedulingGoalPlanSpecification(
        $plan,
        { ...spec, arguments: adapter.targets!.remove(goalSpec.arguments, id) },
        goalParameterSchema(goal_metadata.versions, goalSpec.goal_revision) as never,
        [],
        user,
      );
    }
  }

  /** A staged target's standing in PlanDev; see `targetOutcome` for what that can and cannot say. */
  function outcome(
    target: (typeof staged)[number],
    directives: typeof $activityDirectivesMap,
    run: typeof request,
    revision: typeof specRevision,
    bounds: Interval,
    invocationId: number | undefined,
  ) {
    const name = adapter?.targets?.directiveName(target.id);
    const observation =
      Object.values(directives ?? {}).find(
        d => d.name === name && d.source_scheduling_goal_invocation_id === invocationId,
      ) ?? null;
    const invalid = target.window
      ? windowProblems({ endMs: Date.parse(target.window.end), startMs: Date.parse(target.window.start) }, bounds)
      : [];
    return {
      invalid,
      observation,
      ...targetOutcome(target.id, { hasObservation: observation !== null, request: run, specRevision: revision }),
    };
  }

  function fmt(ms: number) {
    return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 19).replace('T', ' ') : '—';
  }

  function isoInput(ms: number) {
    return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 19) : '';
  }

  function latLon(l: { latDeg: number; lonDeg: number }) {
    return `${Math.abs(l.latDeg).toFixed(2)}°${l.latDeg >= 0 ? 'N' : 'S'} ${Math.abs(l.lonDeg).toFixed(2)}°${l.lonDeg >= 0 ? 'E' : 'W'}`;
  }

  onDestroy(() => {
    loading = loading.then(close);
  });
</script>

<Panel padBody={false}>
  <svelte:fragment slot="header">
    <GridMenu {gridSection} title="3D Mission View" />
    <span class="truncate text-xs text-muted-foreground" title={mission?.catalogUrl}>
      {mission?.label ?? ''}
    </span>
  </svelte:fragment>

  <svelte:fragment slot="body">
    <div class="cosmolabe-panel">
      <div class="cosmolabe-viewer" bind:this={container} />
      {#if status === 'error' || status === 'unavailable' || (status === 'loading' && !viewer)}
        <div class="cosmolabe-overlay" class:error={status === 'error'}>{message}</div>
      {/if}
    </div>
  </svelte:fragment>
</Panel>

<style>
  .cosmolabe-panel {
    display: flex;
    flex-direction: column;
    height: 100%;
    position: relative;
  }
  .cosmolabe-viewer {
    flex: 1;
    min-height: 0;
    position: relative;
  }
  .cosmolabe-overlay {
    align-items: center;
    color: var(--st-gray-60, #666);
    display: flex;
    inset: 0;
    justify-content: center;
    padding: 16px;
    position: absolute;
    text-align: center;
  }
  .cosmolabe-overlay.error {
    color: var(--st-error-red, #b00020);
  }
</style>

import { get } from 'svelte/store';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Errors from '../stores/console';
import { schedulingGoalSpecifications, schedulingPlanSpecification } from '../stores/scheduling';
import { mockUser } from '../tests/mocks/user/mockUser';
import type { DerivationGroupInsertInput } from '../types/external-source';
import type { Model } from '../types/model';
import type { ArgumentsMap, ParametersMap } from '../types/parameter';
import type { Plan } from '../types/plan';
import type { SchedulingGoalPlanSpecification, SchedulingPlanSpecification } from '../types/scheduling';
import type { SequenceTemplate } from '../types/sequence-template';
import type { ActivityLayerFilter } from '../types/timeline';
import effects, { replacePaths } from './effects';
import * as Modals from './modal';
import * as Permissions from './permissions';
import * as Requests from './requests';

const mockPlanStore = await vi.hoisted(() => import('../stores/__mocks__/plan.mock'));

vi.mock('$env/dynamic/public', () => import.meta.env); // https://github.com/sveltejs/kit/issues/8180

vi.mock('./toast', () => ({
  showFailureToast: vi.fn(),
  showSuccessToast: vi.fn(),
}));

const catchErrorSpy = vi.fn();

describe('Handle modal and requests in effects', () => {
  beforeAll(() => {
    vi.mock('../stores/plan', () => ({
      ...mockPlanStore,
    }));
  });

  beforeEach(() => {
    vi.resetAllMocks();
    catchErrorSpy.mockReset();
  });

  describe('updateSchedulingGoalPlanSpecification', () => {
    it('applies saved arguments to the local spec so the next edit merges into them', async () => {
      // Regression: the goal form merges each edit into the stored arguments; the subscription refreshes them
      // late, so a second edit (e.g. longitude after latitude) used to revert the first one.
      const goal = {
        arguments: { latitude: -89.7, longitude: 0 },
        enabled: true,
        goal_id: 1,
        goal_invocation_id: 7,
        goal_metadata: null,
        goal_revision: 1,
        priority: 0,
        simulate_after: false,
        specification_id: 3,
      } as SchedulingGoalPlanSpecification;
      schedulingPlanSpecification.updateValue(() => ({ goals: [goal] }) as SchedulingPlanSpecification);
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        updateSchedulingGoalPlanSpecification: { enabled: true, goal_revision: 1 },
      });

      const { goal_metadata: _, ...setInput } = goal;
      await effects.updateSchedulingGoalPlanSpecification(
        { id: 1, owner: 'test' } as Plan,
        { ...setInput, arguments: { latitude: -89.6, longitude: 0 } },
        { items: { latitude: { type: 'real' }, longitude: { type: 'real' } }, type: 'struct' },
        [],
        mockUser,
      );

      expect(get(schedulingGoalSpecifications)[0].arguments).toEqual({ latitude: -89.6, longitude: 0 });
    });

    it('resolves true only when the update is persisted; refusals and failures leave the local spec alone', async () => {
      const goal = {
        arguments: { latitude: -89.7 },
        enabled: true,
        goal_id: 1,
        goal_invocation_id: 7,
        goal_metadata: null,
        goal_revision: 1,
        priority: 0,
        simulate_after: false,
        specification_id: 3,
      } as SchedulingGoalPlanSpecification;
      const { goal_metadata: _, ...setInput } = goal;
      const schema = { items: { latitude: { type: 'real' } }, type: 'struct' } as const;
      const update = (user = mockUser) =>
        effects.updateSchedulingGoalPlanSpecification(
          { id: 1, owner: 'test' } as Plan,
          { ...setInput, arguments: { latitude: -89.5 } },
          schema as never,
          [],
          user,
        );
      const reset = () =>
        schedulingPlanSpecification.updateValue(() => ({ goals: [goal] }) as SchedulingPlanSpecification);
      vi.spyOn(Errors, 'catchError').mockImplementation(() => {});

      reset();
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        updateSchedulingGoalPlanSpecification: { goal_revision: 1 },
      });
      expect(await update()).toBe(true);

      reset();
      vi.spyOn(Requests, 'reqHasura').mockRejectedValue(new Error('network down'));
      expect(await update()).toBe(false);
      expect(get(schedulingGoalSpecifications)[0].arguments).toEqual({ latitude: -89.7 });

      reset();
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({ updateSchedulingGoalPlanSpecification: null });
      expect(await update()).toBe(false);
      expect(get(schedulingGoalSpecifications)[0].arguments).toEqual({ latitude: -89.7 });

      reset();
      const req = vi.spyOn(Requests, 'reqHasura');
      req.mockClear();
      vi.spyOn(Permissions.queryPermissions, 'UPDATE_SCHEDULING_GOAL_PLAN_SPECIFICATION').mockReturnValueOnce(false);
      expect(await update()).toBe(false);
      expect(req).not.toHaveBeenCalled();
    });
  });

  describe('applyPresetToActivity', () => {
    it('should correctly handle null responses', async () => {
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        apply_preset_to_activity: null,
      });

      vi.spyOn(Modals, 'showConfirmModal').mockResolvedValueOnce({ confirm: true });
      vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);

      await effects.applyPresetToActivity(
        {
          arguments: {},
          associated_activity_type: 'foo',
          id: 1,
          model_id: 1,
          name: 'Foo preset',
          owner: 'test',
        },
        2,
        {
          collaborators: [
            {
              collaborator: 'test',
            },
          ],
          id: 3,
          model: {
            id: 1,
            owner: 'test',
          } as Model,
          owner: 'test',
        } as Plan,
        4,
        mockUser,
      );

      expect(catchErrorSpy).toHaveBeenCalledWith(
        'log',
        'Preset Unable To Be Applied To Activity',
        Error('Unable to apply preset with ID: "1" to directive with ID: "2"'),
      );
    });
  });

  describe('applyTemplateToSimulation', () => {
    it('should correctly handle null responses', async () => {
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        updateSimulation: null,
      });

      vi.spyOn(Modals, 'showConfirmModal').mockResolvedValueOnce({ confirm: true });
      vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);

      await effects.applyTemplateToSimulation(
        {
          arguments: {},
          description: '',
          id: 1,
          owner: 'test',
        },
        {
          arguments: {},
          id: 1,
          revision: 1,
          simulation_end_time: '',
          simulation_start_time: '',
          template: null,
        },
        {
          id: 1,
          owner: 'test',
        } as Plan,
        3,
        mockUser,
      );

      expect(catchErrorSpy).toHaveBeenCalledWith(
        'log',
        'Simulation Update Failed',
        Error('Unable to update simulation with ID: "1"'),
      );
    });
  });

  describe('checkConstraints', () => {
    it('should correctly handle null responses', async () => {
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        checkConstraintsResponse: null,
      });

      vi.spyOn(Modals, 'showConfirmModal').mockResolvedValueOnce({ confirm: true });
      vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);

      await effects.checkConstraints(
        {
          id: 1,
          owner: 'test',
        } as Plan,
        mockUser,
        false,
      );

      expect(catchErrorSpy).toHaveBeenCalledWith(
        'constraint',
        'Check Constraints Failed',
        Error('Unable to check constraints for plan with ID: "1"'),
      );
    });
  });

  describe('insertDerivationGroupForPlan', () => {
    it('should correctly handle null responses', async () => {
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        planExternalSourceLink: null,
      });
      vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);

      await effects.insertDerivationGroupForPlan(
        'Default',
        {
          id: 1,
          owner: 'test',
        } as Plan,
        mockUser,
      );

      expect(catchErrorSpy).not.toHaveBeenCalled();
    });
  });

  describe('deleteDerivationGroupForPlan', () => {
    it('should correctly handle null responses', async () => {
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        id: 1,
      });
      vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);

      await effects.deleteDerivationGroupForPlan(
        'Default',
        {
          id: 1,
          owner: 'test',
        } as Plan,
        mockUser,
      );

      expect(catchErrorSpy).not.toHaveBeenCalled();
    });
  });

  describe('createDerivationGroup', () => {
    it('should correctly handle null responses', async () => {
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        createDerivationGroup: null,
      });
      vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);

      await effects.createDerivationGroup(
        {
          name: 'test',
          source_type_name: 'Example Source',
        } as DerivationGroupInsertInput,
        mockUser,
      );

      expect(catchErrorSpy).toHaveBeenCalledWith(
        'log',
        'Derivation Group Create Failed',
        Error('Unable to create derivation group'),
      );
    });
  });

  describe('getExternalEvents', () => {
    it('should correctly handle null responses', async () => {
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        external_event: null,
      });
      vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);

      await effects.getExternalEvents('test', 'test', mockUser);

      expect(catchErrorSpy).toHaveBeenCalledWith(
        'log',
        'Failed to retrieve external events.',
        Error("Unable to get external events for external source 'test' (derivation group: 'test')."),
      );
    });
  });

  describe('getExternalEventTypesBySource', () => {
    it('should correctly handle null responses', async () => {
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        external_event_type_ids: null,
      });
      vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);

      await effects.getExternalEventTypesBySource('test', 'test', mockUser);

      expect(catchErrorSpy).toHaveBeenCalledWith(
        'log',
        'Failed to retrieve external event types for source',
        Error('Unable to retrieve external event types for source'),
      );
    });
  });

  describe('getExternalEventTypes', () => {
    it('should correctly handle null responses', async () => {
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        plan_derivation_group: null,
      });
      vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);

      await effects.getExternalEventTypes(1, mockUser);

      expect(catchErrorSpy).toHaveBeenCalledWith(
        'log',
        'Failed to retrieve external event types',
        Error('Unable to gather all external event types for the source'),
      );
    });
  });

  // TODO: 'Metadata' will be included for external sources in the future
  // describe('getExternalSourceMetadata', () => {
  //   it('should correctly handle null responses', async () => {
  //     vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
  //       external_source: null,
  //     });
  //     vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);

  //     await effects.getExternalSourceMetadata('test', 'test', mockUser);

  //     expect(catchErrorSpy).toHaveBeenCalledWith(
  //       Error(
  //         "Unable to get external source metadata for external source 'test' (derivation group: 'test'). Source may not exist.",
  //       ),
  //     );
  //   });
  // });

  describe('createActivityDirective', () => {
    it('should correctly handle null responses', async () => {
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        insert_activity_directive_one: null,
      });

      vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);

      await effects.createActivityDirective(
        {},
        '2020-100T00:00:00',
        '',
        'foo',
        {},
        {
          id: 1,
          owner: 'test',
        } as Plan,
        mockUser,
      );

      expect(catchErrorSpy).toHaveBeenCalledWith(
        'log',
        'Activity Directive Create Failed',
        Error('Unable to create activity directive "foo" on plan with ID 1'),
      );
    });
  });

  describe('createActivityDirectiveTags', () => {
    it('should correctly handle null responses', async () => {
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        insert_activity_directive_tags: null,
      });

      vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);

      await effects.createActivityDirectiveTags([], mockUser);

      expect(catchErrorSpy).toHaveBeenCalledWith(
        'log',
        'Create Activity Directive Tags Failed',
        Error('Unable to create activity directive tags'),
      );
    });

    it('should correctly handle empty array responses', async () => {
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        insert_activity_directive_tags: {
          affected_rows: 0,
        },
      });

      vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);

      await effects.createActivityDirectiveTags(
        [
          {
            directive_id: 1,
            plan_id: 0,
            tag_id: 1,
          },
        ],
        mockUser,
      );

      expect(catchErrorSpy).toHaveBeenCalledOnce();
      expect(catchErrorSpy).toHaveBeenCalledWith(
        'log',
        'Create Activity Directive Tags Failed',
        Error('Some activity directive tags were not successfully created'),
      );
    });
  });

  describe('createSequenceTemplate', () => {
    it('should correctly handle null responses', async () => {
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        insert_sequence_template_one: null,
      });

      vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);

      await effects.createSequenceTemplate('', '', 0, '', 0, '', mockUser);

      expect(catchErrorSpy).toHaveBeenCalledWith(
        'log',
        'Create Sequence Template Failed',
        Error('Create Sequence Template Failed'),
      );
    });
  });

  describe('deleteSequenceTemplate', () => {
    it('should correctly handle null responses', async () => {
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        delete_sequence_template_by_pk: null,
      });

      vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);
      vi.spyOn(Modals, 'showConfirmModal').mockResolvedValueOnce({ confirm: true });

      await effects.deleteSequenceTemplate(
        {
          activity_type: 'Example',
          id: 0,
          language: '',
          model_id: 0,
          name: 'Example Sequence',
          owner: 'user',
          parcel_id: 0,
          template_definition: 'definition',
        } as SequenceTemplate,
        mockUser,
      );

      expect(catchErrorSpy).toHaveBeenCalledWith(
        'log',
        'Sequence Template Deletion Failed',
        Error('Unable to delete sequence template with ID: "0"'),
      );
    });
  });

  describe('createSequenceFilter', () => {
    it('should correctly handle null responses', async () => {
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        createSequenceFilter: null,
      });

      vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);

      await effects.createSequenceFilter({} as ActivityLayerFilter, '', 0, mockUser);

      expect(catchErrorSpy).toHaveBeenCalledWith(
        'log',
        'Create Sequence Filter Failed',
        Error('Create Sequence Filter Failed'),
      );
    });
  });

  describe('deleteSequenceFilters', () => {
    it('should correctly handle null responses', async () => {
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        delete_sequence_filter: null,
      });

      vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);
      vi.spyOn(Modals, 'showConfirmModal').mockResolvedValueOnce({ confirm: true });

      await effects.deleteSequenceFilters([1, 2, 3], mockUser);

      expect(catchErrorSpy).toHaveBeenCalledWith(
        'log',
        'Sequence Filter Delete Failed',
        Error('Unable to delete sequence filters with IDs: "1,2,3"'),
      );
    });
  });

  describe('expandTemplates', () => {
    it('should correctly handle null responses', async () => {
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        expandAllTemplates: null,
      });

      vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);

      await effects.expandTemplates(
        [],
        0,
        {
          id: 3,
          model: {
            id: 1,
            owner: 'test',
          } as Model,
          owner: 'test',
        } as Plan,
        mockUser,
      );

      expect(catchErrorSpy).toHaveBeenCalledWith(
        'log',
        'Sequence Templating Failed',
        Error('Sequence Templating Failed'),
      );
    });
  });

  describe('replacePaths', () => {
    it('should find and replace all matching paths in sim config', async () => {
      const modelParameters: ParametersMap = {
        parameter0: { order: 0, schema: { type: 'int' } },
        parameter1: { order: 1, schema: { type: 'path' } },
        parameter2: { order: 2, schema: { items: { x: { type: 'boolean' }, y: { type: 'path' } }, type: 'struct' } },
        parameter3: {
          order: 3,
          schema: { items: { type: 'variant', variants: [{ key: 'A', label: 'A' }] }, type: 'series' },
        },
        parameter4: { order: 4, schema: { items: { type: 'path' }, type: 'series' } },
      };
      const simArgs: ArgumentsMap = {
        parameter0: 1,
        parameter1: 'abcdefg',
        parameter2: {
          x: true,
          y: 'hijklmnop',
        },
        parameter3: ['A'],
        parameter4: ['qrstuvwxyz', 'zyxwvut'],
      };
      const filenames = {
        abcdefg: 'path1',
        hijklmnop: 'path2',
        qrstuvwxyz: 'path3',
        zyxwvut: 'path4',
      };

      const res = replacePaths(modelParameters, simArgs, filenames);

      expect(res).toEqual({
        parameter0: 1,
        parameter1: 'path1',
        parameter2: {
          x: true,
          y: 'path2',
        },
        parameter3: ['A'],
        parameter4: ['path3', 'path4'],
      });
    });
  });
});

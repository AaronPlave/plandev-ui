import type { BaseDefinition, BaseMetadata } from '../types/metadata';
import type { Plan } from '../types/plan';
import type { SchedulingMetadataResponse } from '../types/scheduling';
import type { Tag } from '../types/tags';

export function convertResponseToMetadata<M, D>(schedulingResponse: SchedulingMetadataResponse<M, D>, tags: Tag[]): M {
  const schedulingMetadata: M = {
    ...schedulingResponse,
    ...(schedulingResponse.plans_using
      ? ({
          plans_using: schedulingResponse.plans_using.reduce((plansUsing: Pick<Plan, 'id'>[], planUsing) => {
            if (planUsing.specification) {
              return [
                ...plansUsing,
                {
                  id: planUsing.specification.plan_id,
                },
              ];
            }

            return plansUsing;
          }, []),
        } as Pick<BaseMetadata<BaseDefinition>, 'plans_using'>)
      : { plans_using: [] }),
    tags: schedulingResponse.tags.reduce((finalTags: { tag: Tag }[], { tag_id }) => {
      const tag = tags.find(tag => tag.id === tag_id);
      if (tag) {
        return [...finalTags, { tag }];
      }
      return finalTags;
    }, []),
    versions: schedulingResponse.versions.map(schedulingRevision => ({
      ...schedulingRevision,
      tags: schedulingRevision.tags.reduce((finalTags: { tag: Tag }[], { tag_id }) => {
        const tag = tags.find(tag => tag.id === tag_id);
        if (tag) {
          return [...finalTags, { tag }];
        }
        return finalTags;
      }, []),
    })),
  } as M;

  return schedulingMetadata;
}

/** The goal parameter schema of an invocation's revision (the latest when it has none). */
export function goalParameterSchema<V extends { parameter_schema?: unknown; revision: number }>(
  versions: V[] | undefined,
  revision: number | null | undefined,
): V['parameter_schema'] | null {
  const list = versions ?? [];
  const match = revision != null ? list.find(v => v.revision === revision) : undefined;
  const latest = list.reduce<V | undefined>((a, v) => (!a || v.revision > a.revision ? v : a), undefined);
  return (match ?? latest)?.parameter_schema ?? null;
}

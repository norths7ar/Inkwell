import type { Model, Provider } from "./schema";

export function modelLabel(model: Model, providers: readonly Provider[]) {
  const provider = providers.find((item) => item.id === model.provider_id);
  return `${model.display_name || model.model_id} · ${provider?.name || model.provider_id}`;
}

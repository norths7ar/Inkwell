import { useGlobalSettingsPage } from "../features/settings/GlobalSettingsPage";

export function Settings(props: Parameters<typeof useGlobalSettingsPage>[0]) {
  return useGlobalSettingsPage(props).page;
}

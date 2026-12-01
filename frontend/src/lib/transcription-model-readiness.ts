export interface ModelWithStatus {
  status?: unknown;
}

interface ProviderCommands {
  initialize: string;
  hasAvailableModels: string;
  getAvailableModels: string;
}

const PARAKEET: ProviderCommands = {
  initialize: 'parakeet_init',
  hasAvailableModels: 'parakeet_has_available_models',
  getAvailableModels: 'parakeet_get_available_models',
};

const PROVIDER_COMMANDS: Record<string, ProviderCommands> = {
  localWhisper: {
    initialize: 'whisper_init',
    hasAvailableModels: 'whisper_has_available_models',
    getAvailableModels: 'whisper_get_available_models',
  },
  parakeet: PARAKEET,
  // Soniox transcribes live in the cloud and falls back to Parakeet on this computer when it
  // cannot be reached (plan Q3), so it is ready when Parakeet is. Missing here, every recording
  // with Soniox chosen stopped at "Transcription model not ready" (the owner's report, 2026-12-01).
  soniox: PARAKEET,
};

export function getProviderCommands(provider: string): ProviderCommands | null {
  return PROVIDER_COMMANDS[provider] ?? null;
}

export function hasDownloadingModel(models: ModelWithStatus[]): boolean {
  return models.some(({ status }) => (
    status === 'Downloading'
    || (status !== null && typeof status === 'object' && 'Downloading' in status)
  ));
}

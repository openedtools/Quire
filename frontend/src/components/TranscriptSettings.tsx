import { useState, useEffect } from 'react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Label } from './ui/label';
import { ModelManager } from './WhisperModelManager';
import { ParakeetModelManager } from './ParakeetModelManager';
import { SONIOX_MODEL, SonioxSettings } from './SonioxSettings';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { cloudStatus } from '@/lib/cloud';


export interface TranscriptModelProps {
    // Local engines, and Soniox behind the cloud switch (plan Q3)
    provider: 'localWhisper' | 'parakeet' | 'soniox';
    model: string;
    apiKey?: string | null;
}

export interface TranscriptSettingsProps {
    transcriptModelConfig: TranscriptModelProps;
    setTranscriptModelConfig: (config: TranscriptModelProps) => void;
    onModelSelect?: () => void;
}

export function TranscriptSettings({ transcriptModelConfig, setTranscriptModelConfig, onModelSelect }: TranscriptSettingsProps) {
    const [uiProvider, setUiProvider] = useState<TranscriptModelProps['provider']>(transcriptModelConfig.provider);
    const [cloudAllowed, setCloudAllowed] = useState(false);

    useEffect(() => {
        cloudStatus().then((s) => setCloudAllowed(s.allowed)).catch(() => setCloudAllowed(false));
    }, []);

    const useSoniox = async () => {
        try {
            await invoke('api_save_transcript_config', { provider: 'soniox', model: SONIOX_MODEL, apiKey: null });
            setTranscriptModelConfig({ ...transcriptModelConfig, provider: 'soniox', model: SONIOX_MODEL });
            toast.success('New recordings use Soniox');
            onModelSelect?.();
        } catch (e) {
            toast.error('Could not switch to Soniox', { description: String(e) });
        }
    };

    // Sync uiProvider when backend config changes (e.g., after model selection or initial load)
    useEffect(() => {
        setUiProvider(transcriptModelConfig.provider);
    }, [transcriptModelConfig.provider]);

    const handleWhisperModelSelect = (modelName: string) => {
        // Always update config when model is selected, regardless of current provider
        // This ensures the model is set when user switches back
        setTranscriptModelConfig({
            ...transcriptModelConfig,
            provider: 'localWhisper', // Ensure provider is set correctly
            model: modelName
        });
        // Close modal after selection
        if (onModelSelect) {
            onModelSelect();
        }
    };

    const handleParakeetModelSelect = (modelName: string) => {
        // Always update config when model is selected, regardless of current provider
        // This ensures the model is set when user switches back
        setTranscriptModelConfig({
            ...transcriptModelConfig,
            provider: 'parakeet', // Ensure provider is set correctly
            model: modelName
        });
        // Close modal after selection
        if (onModelSelect) {
            onModelSelect();
        }
    };

    return (
        <div>
            <div>
                {/* <div className="flex justify-between items-center mb-4">
                    <h3 className="text-lg font-semibold text-ink">Transcript Settings</h3>
                </div> */}
                <div className="space-y-4 pb-6">
                    <div>
                        <Label className="block text-sm font-medium text-ink mb-1">
                            Transcript Model
                        </Label>
                        <div className="flex space-x-2 mx-1">
                            <Select
                                value={uiProvider}
                                onValueChange={(value) => {
                                    const provider = value as TranscriptModelProps['provider'];
                                    setUiProvider(provider);
                                }}
                            >
                                <SelectTrigger className='focus:ring-1 focus:ring-accent focus:border-accent'>
                                    <SelectValue placeholder="Select provider" />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="parakeet">⚡ Parakeet (Recommended - Real-time / Accurate)</SelectItem>
                                    <SelectItem value="localWhisper">🏠 Local Whisper (High Accuracy)</SelectItem>
                                    <SelectItem value="soniox">Soniox: sends audio to Soniox (live, about $0.12 an hour of meeting)</SelectItem>
                                </SelectContent>
                            </Select>

                        </div>
                    </div>

                    {uiProvider === 'localWhisper' && (
                        <div className="mt-6">
                            <ModelManager
                                selectedModel={transcriptModelConfig.provider === 'localWhisper' ? transcriptModelConfig.model : undefined}
                                onModelSelect={handleWhisperModelSelect}
                                autoSave={true}
                            />
                        </div>
                    )}

                    {uiProvider === 'soniox' && (
                        <SonioxSettings
                            cloudAllowed={cloudAllowed}
                            active={transcriptModelConfig.provider === 'soniox'}
                            onUse={useSoniox}
                        />
                    )}

                    {uiProvider === 'parakeet' && (
                        <div className="mt-6">
                            <ParakeetModelManager
                                selectedModel={transcriptModelConfig.provider === 'parakeet' ? transcriptModelConfig.model : undefined}
                                onModelSelect={handleParakeetModelSelect}
                                autoSave={true}
                            />
                        </div>
                    )}


                </div>
            </div>
        </div >
    )
}








